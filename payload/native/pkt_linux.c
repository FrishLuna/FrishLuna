/* pkt_linux.c — Linux wrapper.node SSO hook
 *
 * 目标与 pkt.c 相同：
 *   send = JS 参数转换器 (out24B, env, value)；参数是 Buffer 时绕过 napi_coerce_to_string
 *          直写 QQ 自己的 24 字节字符串，避免二进制被 UTF-8 有损替换（OIDB 145 invalid pkg）
 *   recv = NodeISendSsoCmdReqCallback 的适配体 (self, result, errMsg, rspStruct)；
 *          回执在 rspStruct 里是无损的 {cap, size, data*}，这里 memcpy 出来供 JS 取走
 *
 * 与 pkt.c 的差异：
 *   - 不需要 QQ 的 resize 偏移：24 字节结构按反汇编布局自建（_Znwm 分配）
 *   - detour 用 mprotect + mov rax,imm64 / jmp rax（被覆盖的序言全是 push/sub，可整段搬移）
 *   - napi_* 全部 dlsym 解析，不依赖 node 头文件与链接期符号
 *
 * 版本 RVA（wrapper.node，3.2.32-52194）：
 *   send = 0x6C45D20   recv = 0x393D700
 *
 * JS 接口：initHook(sendRva, recvRva) → boolean；lastError()；takeRsp()；takeRecv()
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <link.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

typedef void *napi_env;
typedef void *napi_value;
typedef int napi_status;

#define napi_ok 0
#define NAPI_AUTO_LENGTH ((size_t)-1)
#define CAP_MAX (1024 * 1024)

typedef napi_status (*pfn_is_buffer)(napi_env, napi_value, bool *);
typedef napi_status (*pfn_get_buffer_info)(napi_env, napi_value, void **, size_t *);
typedef napi_status (*pfn_create_buffer_copy)(napi_env, size_t, const void *, void **, napi_value *);
typedef napi_status (*pfn_create_string_latin1)(napi_env, const char *, size_t, napi_value *);
typedef napi_status (*pfn_create_string_utf8)(napi_env, const char *, size_t, napi_value *);
typedef napi_status (*pfn_create_function)(napi_env, const char *, size_t, void *, void *, napi_value);
typedef napi_status (*pfn_set_named_property)(napi_env, napi_value, const char *, napi_value);
typedef napi_status (*pfn_get_boolean)(napi_env, bool, napi_value *);
typedef napi_status (*pfn_get_null)(napi_env, napi_value *);
typedef napi_status (*pfn_get_cb_info)(napi_env, void *, size_t *, napi_value *, void *, void *);
typedef napi_status (*pfn_get_value_string_utf8)(napi_env, napi_value, char *, size_t, size_t *);

static struct {
  pfn_is_buffer             is_buffer;
  pfn_get_buffer_info       get_buffer_info;
  pfn_create_buffer_copy    create_buffer_copy;
  pfn_create_string_latin1  create_string_latin1;
  pfn_create_string_utf8    create_string_utf8;
  pfn_create_function       create_function;
  pfn_set_named_property    set_named_property;
  pfn_get_boolean           get_boolean;
  pfn_get_null              get_null;
  pfn_get_cb_info           get_cb_info;
  pfn_get_value_string_utf8 get_value_string_utf8;
} N;

static int resolve_napi(void) {
  N.is_buffer = (pfn_is_buffer)dlsym(RTLD_DEFAULT, "napi_is_buffer");
  N.get_buffer_info = (pfn_get_buffer_info)dlsym(RTLD_DEFAULT, "napi_get_buffer_info");
  N.create_buffer_copy = (pfn_create_buffer_copy)dlsym(RTLD_DEFAULT, "napi_create_buffer_copy");
  N.create_string_latin1 = (pfn_create_string_latin1)dlsym(RTLD_DEFAULT, "napi_create_string_latin1");
  N.create_string_utf8 = (pfn_create_string_utf8)dlsym(RTLD_DEFAULT, "napi_create_string_utf8");
  N.create_function = (pfn_create_function)dlsym(RTLD_DEFAULT, "napi_create_function");
  N.set_named_property = (pfn_set_named_property)dlsym(RTLD_DEFAULT, "napi_set_named_property");
  N.get_boolean = (pfn_get_boolean)dlsym(RTLD_DEFAULT, "napi_get_boolean");
  N.get_null = (pfn_get_null)dlsym(RTLD_DEFAULT, "napi_get_null");
  N.get_cb_info = (pfn_get_cb_info)dlsym(RTLD_DEFAULT, "napi_get_cb_info");
  N.get_value_string_utf8 = (pfn_get_value_string_utf8)dlsym(RTLD_DEFAULT, "napi_get_value_string_utf8");
  return N.is_buffer && N.get_buffer_info && N.create_buffer_copy && N.create_string_latin1 &&
         N.create_function && N.set_named_property && N.get_boolean && N.get_null &&
         N.get_cb_info && N.get_value_string_utf8;
}

/* ---------------- 状态 ---------------- */

static int g_installed = 0;
static char g_err[256];
static uintptr_t g_base = 0, g_size = 0;
static void *g_send_tgt, *g_recv_tgt, *g_send_orig, *g_recv_orig;
static void *(*g_znwm)(size_t);

static unsigned char g_cap[CAP_MAX];
static size_t g_caplen = 0;
static pthread_mutex_t g_lock = PTHREAD_MUTEX_INITIALIZER;

static void seterr(const char *m) { snprintf(g_err, sizeof(g_err), "%s", m ? m : ""); }

static int cb_phdr(struct dl_phdr_info *info, size_t sz, void *data) {
  (void)sz; (void)data;
  const char *name = info->dlpi_name ? info->dlpi_name : "";
  size_t n = strlen(name);
  if (n < 12 || strcmp(name + n - 12, "wrapper.node") != 0) return 0;
  g_base = (uintptr_t)info->dlpi_addr;
  size_t hi = 0;
  for (int i = 0; i < info->dlpi_phnum; i++) {
    if (info->dlpi_phdr[i].p_type != PT_LOAD) continue;
    size_t end = info->dlpi_phdr[i].p_vaddr + info->dlpi_phdr[i].p_memsz;
    if (end > hi) hi = end;
  }
  g_size = hi;
  return 1;
}

/* 装 N 字节绝对跳转，返回含被搬移序言的 trampoline */
static void *install_jump(void *target, void *handler, size_t n) {
  long pg = sysconf(_SC_PAGESIZE);
  uintptr_t start = (uintptr_t)target & ~(uintptr_t)(pg - 1);
  uintptr_t end = ((uintptr_t)target + n + pg - 1) & ~(uintptr_t)(pg - 1);
  if (mprotect((void *)start, end - start, PROT_READ | PROT_WRITE | PROT_EXEC) != 0) {
    seterr("mprotect 失败");
    return NULL;
  }
  unsigned char *tramp = mmap(NULL, 64, PROT_READ | PROT_WRITE | PROT_EXEC,
                              MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (tramp == MAP_FAILED) { seterr("mmap 失败"); return NULL; }
  memcpy(tramp, target, n);
  tramp[n] = 0x48; tramp[n + 1] = 0xB8;
  *(uint64_t *)(tramp + n + 2) = (uintptr_t)target + n;
  tramp[n + 10] = 0xFF; tramp[n + 11] = 0xE0;

  unsigned char *p = (unsigned char *)target;
  p[0] = 0x48; p[1] = 0xB8;
  *(uint64_t *)(p + 2) = (uintptr_t)handler;
  p[10] = 0xFF; p[11] = 0xE0;
  for (size_t i = 12; i < n; i++) p[i] = 0x90;
  __builtin___clear_cache((char *)target, (char *)target + n);
  return tramp;
}

/* 24 字节 QQ 字符串：byte0 低位=长串标志；短串 data=+1 len=flag>>1；长串 len=+8 ptr=+0x10 */
static void build_qstr(void *out, const void *data, size_t len) {
  unsigned char *o = (unsigned char *)out;
  if (!o) return;
  if (len < 0x17) {
    o[0] = (unsigned char)(len * 2);
    if (len) memcpy(o + 1, data, len);
    o[1 + len] = 0;
    return;
  }
  size_t alloc = (len + 0x10) & ~(size_t)0xF;
  void *p = g_znwm ? g_znwm(alloc) : NULL;
  if (!p) return;
  *(void **)(o + 0x10) = p;
  *(uint64_t *)(o + 0) = (uint64_t)alloc | 1;
  *(uint64_t *)(o + 8) = (uint64_t)len;
  memset(p, 0, len);
  memcpy(p, data, len);
  ((char *)p)[len] = 0;
}

static void *send_detour(void *out, napi_env env, napi_value value) {
  bool isbuf = false;
  if (env && value && N.is_buffer(env, value, &isbuf) == napi_ok && isbuf) {
    void *data = NULL;
    size_t len = 0;
    if (N.get_buffer_info(env, value, &data, &len) == napi_ok && data) {
      build_qstr(out, data, len);
      return out;
    }
  }
  return ((void *(*)(void *, napi_env, napi_value))g_send_orig)(out, env, value);
}

static void *recv_detour(void *self, int result, void *errmsg, void *rsp) {
  (void)errmsg;
  /* rsp = {cap, size, data*}；只有成功回执才抓，且对 size/指针做范围校验 */
  if (result == 0 && rsp) {
    size_t sz = ((size_t *)rsp)[1];
    void *dp = *(void **)((char *)rsp + 16);
    uintptr_t p = (uintptr_t)dp;
    if (dp && sz > 0 && sz <= CAP_MAX && p > 0x10000 && (p >> 47) == 0) {
      pthread_mutex_lock(&g_lock);
      memcpy(g_cap, dp, sz);
      g_caplen = sz;
      pthread_mutex_unlock(&g_lock);
    }
  }
  return ((void *(*)(void *, int, void *, void *))g_recv_orig)(self, result, errmsg, rsp);
}

static napi_value cb_inithook(napi_env env, void *info) {
  napi_value argv[2], out;
  size_t argc = 2;
  char buf[2][32] = {{0}};

  if (!N.get_cb_info || N.get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 2) {
    seterr("initHook 需要 send_rva 和 recv_rva 两个十六进制字符串");
    goto out;
  }
  for (int i = 0; i < 2; i++) {
    size_t n = 0;
    if (N.get_value_string_utf8(env, argv[i], buf[i], sizeof(buf[i]), &n) != napi_ok || n == 0) {
      seterr("参数不是十六进制字符串");
      goto out;
    }
  }
  if (g_installed) { N.get_boolean(env, true, &out); return out; }

  dl_iterate_phdr(cb_phdr, NULL);
  if (!g_base) { seterr("未找到已加载的 wrapper.node"); goto out; }
  g_znwm = (void *(*)(size_t))dlsym(RTLD_DEFAULT, "_Znwm");

  {
    uintptr_t s = 0, r = 0;
    const char *a = buf[0], *b = buf[1];
    for (; *a; a++) {
      int d = (*a >= '0' && *a <= '9') ? *a - '0'
            : (*a >= 'a' && *a <= 'f') ? *a - 'a' + 10
            : (*a >= 'A' && *a <= 'F') ? *a - 'A' + 10 : -1;
      if (d < 0) break;
      s = (s << 4) | (uintptr_t)d;
    }
    for (; *b; b++) {
      int d = (*b >= '0' && *b <= '9') ? *b - '0'
            : (*b >= 'a' && *b <= 'f') ? *b - 'a' + 10
            : (*b >= 'A' && *b <= 'F') ? *b - 'A' + 10 : -1;
      if (d < 0) break;
      r = (r << 4) | (uintptr_t)d;
    }
    if (!s || !r) { seterr("RVA 解析失败"); goto out; }
    g_send_tgt = (void *)(g_base + s);
    g_recv_tgt = (void *)(g_base + r);
  }

  g_send_orig = install_jump(g_send_tgt, (void *)send_detour, 12);
  if (!g_send_orig) goto out;
  g_recv_orig = install_jump(g_recv_tgt, (void *)recv_detour, 15);
  if (!g_recv_orig) goto out;
  g_installed = 1;

out:
  N.get_boolean(env, g_installed != 0, &out);
  return out;
}

static napi_value cb_lasterror(napi_env env, void *info) {
  (void)info;
  napi_value s = NULL;
  N.create_string_utf8(env, g_err, strlen(g_err), &s);
  return s;
}

static napi_value cb_takersp(napi_env env, void *info) {
  (void)info;
  napi_value s = NULL;
  pthread_mutex_lock(&g_lock);
  if (g_caplen) {
    N.create_string_latin1(env, (const char *)g_cap, g_caplen, &s);
    g_caplen = 0;
  }
  pthread_mutex_unlock(&g_lock);
  if (!s) N.get_null(env, &s);
  return s;
}

static napi_value cb_takerecv(napi_env env, void *info) {
  (void)info;
  napi_value b = NULL;
  pthread_mutex_lock(&g_lock);
  if (g_caplen) {
    N.create_buffer_copy(env, g_caplen, g_cap, NULL, &b);
    g_caplen = 0;
  }
  pthread_mutex_unlock(&g_lock);
  if (!b) N.get_null(env, &b);
  return b;
}

__attribute__((visibility("default")))
napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  napi_value fn = NULL;
  if (!resolve_napi()) {
    seterr("napi 符号解析失败");
    return exports;
  }
  if (N.create_function(env, "initHook", NAPI_AUTO_LENGTH, (void *)cb_inithook, NULL, &fn) == napi_ok)
    N.set_named_property(env, exports, "initHook", fn);
  if (N.create_function(env, "lastError", NAPI_AUTO_LENGTH, (void *)cb_lasterror, NULL, &fn) == napi_ok)
    N.set_named_property(env, exports, "lastError", fn);
  if (N.create_function(env, "takeRsp", NAPI_AUTO_LENGTH, (void *)cb_takersp, NULL, &fn) == napi_ok)
    N.set_named_property(env, exports, "takeRsp", fn);
  if (N.create_function(env, "takeRecv", NAPI_AUTO_LENGTH, (void *)cb_takerecv, NULL, &fn) == napi_ok)
    N.set_named_property(env, exports, "takeRecv", fn);
  return exports;
}

__attribute__((visibility("default")))
int node_api_module_get_api_version_v1(void) {
  return 8;
}
