/* Run the generated agent's parser and dispatch with no second model loaded.
 * The substitutes are the architecture check, which normally reads the GGUF, an
 * image encoder that makes three tokens of any picture, and a session that is
 * only its tokens, for the files a chat is saved in. */
#define DS4_AGENT_TEST
#define DS4_AGENT_TEST_NO_MAIN
#define ds4_engine_is_mistral5 test_is_mistral
#define ds4_engine_vocab_size test_vocab_size
#define ds4_engine_vision_encode_memory test_encode
#define ds4_prompt_append_vision test_append_vision
#define ds4_engine_embd_dim test_embd_dim
#define ds4_engine_has_vision test_has_vision
#define ds4_engine_routed_quant_bits test_quant_bits
#define ds4_engine_model_id test_model_id
#define ds4_kvstore_render_tokens_text test_render
#define ds4_tokenize_rendered_chat test_tokenize_rendered
#define ds4_session_ctx test_ctx
#define ds4_session_tokens test_tokens
#define ds4_session_pos test_pos
#define ds4_session_common_prefix test_common_prefix
#define ds4_chat_begin test_chat_begin
#define ds4_chat_append_message test_chat_append
#define ds4_session_sync test_sync
#define ds4_session_sync_multimodal test_sync_multimodal
#define ds4_session_save_payload test_save_payload
#define ds4_session_load_payload test_load_payload
#define ds4_session_set_test_images test_set_images
#define ds4_session_invalidate test_invalidate
#include "panel.c"
#include <sys/resource.h>

static bool mistral;
bool test_is_mistral(ds4_engine *engine) {
    (void)engine;
    return mistral;
}

#define EVENT(s) "\033]7770;" s "\a"

static void check_batch(agent_worker *w) {
    const char *chunks[] = {
        "[TOOL_", "CALLS]read[ARGS]{\"path\":\"two words.txt\"}",
        "[TOOL_CALLS]bash[ARGS]{\"command\":\"printf first\\nprintf second; exit 7\"}",
        "[TOOL_CALLS]view_image[ARGS]{}",
        "[TOOL_CALLS]read[ARGS]{\"path\":\"missing\"}"
    };
    agent_dsml_parser p;
    char *rendered = agent_test_stream_capture(AGENT_TOOL_SYNTAX_MISTRAL5, chunks, 5, &p, NULL);
    AGENT_TEST_ASSERT(p.state == AGENT_DSML_DONE && p.calls.len == 4);
    AGENT_TEST_ASSERT(!strstr(rendered, "🛠️") && !strstr(rendered, "[ARGS]"));
    free(rendered);
    char round[41] = {0};
    agent_tool_observation obs = agent_execute_tool_observation(w, &p.calls, round);
    AGENT_TEST_ASSERT(obs.part_count == 1 && strstr(obs.parts[0].text, "firstsecond"));
    AGENT_TEST_ASSERT(!strstr(obs.parts[0].text, "🛠️"));
    const char *order[] = {
        "🛠️ Reading two words.txt\n🛠️ $ printf first…\n🛠️ view_image\n🛠️ Reading missing\n",
        EVENT("run 1 read"), ";done 1 b=", " read=1-120 part\a",
        EVENT("run 2 bash"), "firstsecond", ";done 2 b=", " err why=exit 7\a",
        EVENT("run 3 view_image"), ";done 3 b=", " err why=view_image requires path\a",
        EVENT("run 4 read"), ";done 4 b=", " err why="
    };
    const char *s = w->out;
    for (size_t i = 0; i < sizeof(order)/sizeof(*order); i++) {
        const char *at = s ? strstr(s, order[i]) : NULL;
        if (!at) fprintf(stderr, "Missing event %s in %s\n", order[i], w->out ? w->out : "");
        AGENT_TEST_ASSERT(at);
        if (!at) break;
        s = at + strlen(order[i]);
    }
    AGENT_TEST_ASSERT(!strstr(w->out, "printf second") && !strstr(w->out, "file contents"));
    agent_tool_observation_free(&obs);
    agent_dsml_parser_free(&p);
}

static void check_read(agent_worker *w, const char *json, const char *expected) {
    agent_tool_call call = {0};
    AGENT_TEST_ASSERT(agent_mistral_args(&call, json));
    char *result = agent_tool_read(w, &call);
    AGENT_TEST_ASSERT(strstr(result, expected));
    free(result);
    agent_tool_call_free(&call);
}

/* Each model and prompt has a file of its own, and the same pair the same one. */
static void check_sysprompt_path(void) {
    agent_worker w = {0};
    w.cache_dir = "/tmp";
    char *first, *model, *text;
    agent_panel_sysprompt_path(&w, "a.gguf", "prompt", 6); first = xstrdup(w.sysprompt_path);
    agent_panel_sysprompt_path(&w, "b.gguf", "prompt", 6); model = xstrdup(w.sysprompt_path);
    agent_panel_sysprompt_path(&w, "a.gguf", "prompt2", 7); text = xstrdup(w.sysprompt_path);
    AGENT_TEST_ASSERT(strcmp(first, model) && strcmp(first, text) && strcmp(model, text));
    agent_panel_sysprompt_path(&w, "a.gguf", "prompt", 6);
    AGENT_TEST_ASSERT(!strcmp(first, w.sysprompt_path) && strstr(first, "/sysprompt.proxima-"));
    free(first); free(model); free(text); free(w.sysprompt_path);
}

static char *run_json(agent_worker *w, const char *name, const char *json) {
    agent_tool_call call = {.name = xstrdup(name)};
    AGENT_TEST_ASSERT(agent_mistral_args(&call, json));
    char *res = agent_panel_repeat_note(&call, agent_panel_syntax_note(&call,
        agent_panel_path_note(&call, agent_execute_tool_call(w, &call))));
    agent_tool_call_free(&call);
    return res;
}

static void expect(char *res, const char *wanted, const char *unwanted) {
    if (!strstr(res, wanted) || (unwanted && strstr(res, unwanted)))
        fprintf(stderr, "wanted: %s\nunwanted: %s\ngot: %s\n", wanted, unwanted ? unwanted : "-", res);
    AGENT_TEST_ASSERT(strstr(res, wanted) && !(unwanted && strstr(res, unwanted)));
    free(res);
}

/* A failed edit names the lines to use, without a new read of the file. */
static void check_edit_hint(agent_worker *w) {
    FILE *f = fopen("edit.py", "w");
    if (!f) return;
    fputs("def a():\n    x = 1\n    return x\n\ndef b():\n    x = 1\n    return x + 1\n", f);
    fclose(f);
    expect(run_json(w, "edit", "{\"path\":\"edit.py\",\"old\":\"    x = 1\",\"new\":\"y\"}"),
           "It is at lines 2, 6. Add the lines around", NULL);
    expect(run_json(w, "edit", "{\"path\":\"edit.py\",\"old\":\"def b():\\n  x = 1\\n  return x + 1\",\"new\":\"y\"}"),
           "lines 5-7 (3 of 3 lines match apart from indentation). Copy old exactly from it:\n"
           "def b():\n    x = 1\n    return x + 1\n", NULL);
    expect(run_json(w, "edit", "{\"path\":\"edit.py\",\"old\":\"class Z:\\n    pass\",\"new\":\"y\"}"),
           "No similar text is in this file", "closest");
    /* The right edit is not touched, and an empty or missing file is no crash. */
    expect(run_json(w, "edit", "{\"path\":\"edit.py\",\"old\":\"return x + 1\",\"new\":\"return x + 2\"}"),
           "edit.py", "closest");
    f = fopen("empty.py", "w");
    if (f) fclose(f);
    expect(run_json(w, "edit", "{\"path\":\"empty.py\",\"old\":\"a\",\"new\":\"b\"}"), "No similar text", NULL);
    expect(run_json(w, "edit", "{\"path\":\"nowhere.py\",\"old\":\"a\",\"new\":\"b\"}"), "Tool error", "similar");
}

/* A name nearly right is answered with the names that are really there. */
static void check_path_hint(agent_worker *w) {
    mkdir("shots", 0700); mkdir("shots/views", 0700); mkdir("shots/viewers", 0700); mkdir("shots/bin", 0700);
    static const char *const files[] = {"shots/pagina.png", "shots/ui-very-different.png", "shots/notes.txt",
        "shots/.page.png", "shots/Pag\x07ina.png", "shots/views/export.js"};
    for (size_t i = 0; i < sizeof(files) / sizeof(files[0]); i++) {
        FILE *f = fopen(files[i], "w");
        AGENT_TEST_ASSERT(f != NULL);
        fclose(f);
    }
    expect(run_json(w, "read", "{\"path\":\"shots/page.png\"}"),
           "There is no shots/page.png. The closest names there: shots/pagina.png, shots/ui-very-different.png.\n", NULL);
    expect(run_json(w, "edit", "{\"path\":\"./shots/note.txt\",\"old\":\"a\",\"new\":\"b\"}"), "there: ./shots/notes.txt.\n", "png");
    /* The part of the path that is missing, and only folders for a folder. */
    expect(run_json(w, "read", "{\"path\":\"shots/view/export.js\"}"),
           "There is no folder shots/view. The closest names there: shots/views, shots/viewers.\n", NULL);
    expect(run_json(w, "list", "{\"path\":\"shots/nothing-like-it/\"}"), "There is no folder shots/nothing-like-it.\n", "closest");
    expect(run_json(w, "read", "{\"path\":\"shots/zzzzzzzzzz\"}"), "Tool error", "There is no");
    /* What exists, a new file and an empty path have nothing to correct. */
    expect(run_json(w, "read", "{\"path\":\"shots/notes.txt\"}"), "notes.txt", "There is no");
    expect(run_json(w, "write", "{\"path\":\"shots/note.txt\",\"content\":\"a\"}"), "Wrote", "There is no");
    expect(run_json(w, "read", "{\"path\":\"\"}"), "Tool error", "There is no");
    char path[400] = "shots/"; memset(path + 6, 'a', 300); strcpy(path + 306, ".png");
    agent_tool_call call = {.name = xstrdup("view_image")};
    char json[440]; snprintf(json, sizeof(json), "{\"path\":\"%s\"}", path);
    AGENT_TEST_ASSERT(agent_mistral_args(&call, json));
    free(agent_panel_path_hint(&call));
    agent_tool_call_free(&call);
    AGENT_TEST_ASSERT(agent_panel_distance("pagina", "page") == 3 && agent_panel_distance("UI", "ui") == 0 &&
                      agent_panel_distance("", "abc") == 3);
}

/* The same call with the same result is remarked from the second time on. */
static void check_repeat_note(agent_worker *w) {
    const char *note = "[This call and its result are the same as the last ";
    expect(run_json(w, "list", "{\"path\":\".\"}"), "edit.py", note);
    expect(run_json(w, "list", "{\"path\":\".\"}"), "the last 1 time. Do not", NULL);
    expect(run_json(w, "list", "{\"path\":\".\"}"), "the last 2 times. Do not", NULL);
    expect(run_json(w, "read", "{\"path\":\"edit.py\"}"), "def a", note);
    expect(run_json(w, "list", "{\"path\":\".\"}"), "edit.py", note);
    /* A command is compared by its output: its header has a job and a time. */
    expect(run_json(w, "bash", "{\"command\":\"echo same; exit 3\"}"), "same", note);
    expect(run_json(w, "bash", "{\"command\":\"echo same; exit 3\"}"), note, NULL);
    expect(run_json(w, "bash", "{\"command\":\"echo x >> grow; wc -c < grow\"}"), "2", note);
    expect(run_json(w, "bash", "{\"command\":\"echo x >> grow; wc -c < grow\"}"), "4", note);
}

/* DwarfStar stops a turn that repeats whole rounds. Our notes count the repeats
 * inside the result, so its digest has to be taken before they are added. */
static void check_loop_round(agent_worker *w) {
    agent_tool_call call = {.name = xstrdup("list")};
    AGENT_TEST_ASSERT(agent_mistral_args(&call, "{\"path\":\".\"}"));
    agent_tool_calls calls = {.v = &call, .len = 1, .cap = 1};
    agent_tool_loop loop = {0};
    for (int copies = 1; copies <= 4; copies++) {
        char round[41] = "the same reasoning";
        agent_tool_observation obs = agent_execute_tool_observation(w, &calls, round);
        AGENT_TEST_ASSERT(obs.part_count == 1);
        AGENT_TEST_ASSERT(copies == 1 || strstr(obs.parts[0].text, "[This call and its result are the same"));
        AGENT_TEST_ASSERT(agent_loop_record_round(&loop, round) == copies);
        agent_tool_observation_free(&obs);
    }
    agent_tool_call_free(&call);
}

/* A file that no longer parses is reported with the edit that broke it. */
static void check_syntax_note(agent_worker *w) {
    const char *note = "it now has a syntax error";
    expect(run_json(w, "write", "{\"path\":\"it's ok.py\",\"content\":\"def f():\\n    return 1\\n\"}"), "Wrote", note);
    expect(run_json(w, "edit", "{\"path\":\"it's ok.py\",\"old\":\"f():\",\"new\":\"f(:\"}"), note, NULL);
    expect(run_json(w, "write", "{\"path\":\"a.json\",\"content\":\"{\\\"a\\\": 1,}\"}"), note, NULL);
    expect(run_json(w, "write", "{\"path\":\"b.json\",\"content\":\"// note\\n{\\\"a\\\": 1,}\"}"), "Wrote", note);
    expect(run_json(w, "write", "{\"path\":\"a.txt\",\"content\":\"def f(:\"}"), "Wrote", note);
    expect(run_json(w, "write", "{\"path\":\"a.sh\",\"content\":\"if true; then\\n\"}"), note, NULL);
    if (system("command -v node >/dev/null") == 0) {
        expect(run_json(w, "write", "{\"path\":\"a.js\",\"content\":\"const a = ;\"}"), note, NULL);
        expect(run_json(w, "write", "{\"path\":\"b.js\",\"content\":\"import a from './c.js';\\nexport const b = a;\"}"), "Wrote", note);
        expect(run_json(w, "write", "{\"path\":\"c.js\",\"content\":\"const a = <b>x</b>;\"}"), "Wrote", note);
    }
}

/* Letters of other alphabets, and what looks like them but belongs in any text. */
static void check_foreign(void) {
    const char *yes[] = {"同一", "الحالية", "แก้", "כדי", "привет", "かな", "한", "\xe0\xb8"};
    const char *no[] = {"perché è già", "μ Σ", "→ … “x” €", "✅ 😀 ️", "ệ ạ", "─│", ""};
    for (size_t i = 0; i < 8; i++) AGENT_TEST_ASSERT(agent_panel_foreign(yes[i], strlen(yes[i])));
    for (size_t i = 0; i < 7; i++) {
        if (agent_panel_foreign(no[i], strlen(no[i]))) fprintf(stderr, "foreign: %s\n", no[i]);
        AGENT_TEST_ASSERT(!agent_panel_foreign(no[i], strlen(no[i])));
    }
}

static int encoded; /* Pictures that reached the encoder. */
static int patches = 3; /* The tokens it makes of a picture. */

int test_vocab_size(ds4_engine *engine) {
    (void)engine;
    return 1000;
}

int test_encode(ds4_engine *engine, const uint8_t *bytes, size_t len, ds4_vision_embedding *out,
                char *err, size_t err_len) {
    (void)engine; (void)err; (void)err_len;
    encoded++;
    out->token_count = (uint32_t)patches;
    out->width = 30;
    out->data = malloc(4 * (size_t)patches * sizeof(float));
    for (int i = 0; i < 4 * patches; i++) out->data[i] = (float)bytes[0] + (float)i / 3;
    if (len == 13) out->data[5] = NAN; /* A picture the encoder fails on. */
    out->fingerprint[0] = bytes[0];
    return 1;
}

int test_append_vision(ds4_engine *engine, ds4_tokens *tokens, ds4_vision_span *span,
                       ds4_vision_embedding *embedding, char *err, size_t err_len) {
    (void)engine; (void)err; (void)err_len;
    span->token_start = (uint32_t)tokens->len;
    span->embedding = *embedding;
    for (uint32_t i = 0; i < embedding->token_count; i++) ds4_tokens_push(tokens, 7);
    return 1;
}

int test_embd_dim(ds4_engine *engine) { (void)engine; return 4; }
bool test_has_vision(ds4_engine *engine) { (void)engine; return true; }
int test_quant_bits(ds4_engine *engine) { (void)engine; return 2; }
int test_model_id(ds4_engine *engine) { (void)engine; return 7; }

/* The session: its tokens, the pictures it has seen and what it did. */
static ds4_tokens live;
static size_t live_images;
static int synced, fail_payload;
int test_ctx(ds4_session *s) { (void)s; return 1000; }
const ds4_tokens *test_tokens(ds4_session *s) { (void)s; return &live; }
int test_pos(ds4_session *s) { (void)s; return live.len; }
int test_common_prefix(ds4_session *s, const ds4_tokens *tokens) {
    (void)s;
    int i = 0;
    while (i < live.len && i < tokens->len && live.v[i] == tokens->v[i]) i++;
    return i;
}
void test_chat_begin(ds4_engine *engine, ds4_tokens *out) { (void)engine; ds4_tokens_push(out, 1); }
void test_chat_append(ds4_engine *engine, ds4_tokens *out, const char *role, const char *text) {
    (void)engine;
    ds4_tokens_push(out, role[0]);
    ds4_tokens_push(out, (int)strlen(text));
}
void test_invalidate(ds4_session *s) { (void)s; live.len = 0; }
void test_set_images(ds4_session *s, const ds4_vision_span *images, size_t n) {
    (void)s; (void)images;
    live_images = n;
}
int test_sync(ds4_session *s, const ds4_tokens *tokens, char *err, size_t err_len) {
    (void)s; (void)err; (void)err_len;
    synced++;
    ds4_tokens_free(&live);
    ds4_tokens_copy(&live, tokens);
    return 0;
}
int test_sync_multimodal(ds4_session *s, const ds4_tokens *tokens, const ds4_vision_span *images,
                         size_t n, char *err, size_t err_len) {
    test_set_images(s, images, n);
    return test_sync(s, tokens, err, err_len);
}
int test_save_payload(ds4_session *s, FILE *fp, char *err, size_t err_len) {
    (void)s;
    for (int i = 0; i < live.len; i++) if (!agent_put_u32(fp, (uint32_t)live.v[i])) return 1;
    if (fail_payload) snprintf(err, err_len, "no room for the state");
    return fail_payload;
}
int test_load_payload(ds4_session *s, FILE *fp, uint64_t bytes, char *err, size_t err_len) {
    (void)s; (void)err; (void)err_len;
    live.len = 0;
    for (uint32_t id; bytes; bytes -= 4) {
        if (bytes < 4 || !agent_get_u32(fp, &id)) return 1;
        ds4_tokens_push(&live, (int)id);
    }
    return 0;
}
char *test_render(ds4_engine *engine, const ds4_tokens *tokens, size_t *len) {
    (void)engine;
    agent_buf b = {0};
    for (int i = 0; i < tokens->len; i++) {
        char id[16];
        snprintf(id, sizeof(id), "%d ", tokens->v[i]);
        agent_buf_puts(&b, id);
    }
    *len = b.len;
    return agent_buf_take(&b);
}
void test_tokenize_rendered(ds4_engine *engine, const char *text, ds4_tokens *out) {
    (void)engine;
    for (char *end; ; text = end) {
        long id = strtol(text, &end, 10);
        if (end == text) return;
        ds4_tokens_push(out, (int)id);
    }
}

/* What a call writes to stderr. The caller frees nothing: one at a time. */
static int said_console;
static FILE *said_file;
static void said_start(void) {
    fflush(stderr);
    said_file = tmpfile();
    said_console = dup(STDERR_FILENO);
    dup2(fileno(said_file), STDERR_FILENO);
}
static const char *said_end(void) {
    static char text[2000];
    fflush(stderr);
    dup2(said_console, STDERR_FILENO);
    close(said_console);
    rewind(said_file);
    text[fread(text, 1, sizeof(text) - 1, said_file)] = 0;
    fclose(said_file);
    return text;
}

static int files_in(const char *dir, const char *part, char *found) {
    int n = 0;
    DIR *d = opendir(dir);
    for (struct dirent *e; d && (e = readdir(d));)
        if (strstr(e->d_name, part)) n++, found ? (void)snprintf(found, 200, "%s/%s", dir, e->d_name) : (void)0;
    if (d) closedir(d);
    return n;
}

static void overwrite(const char *path, long at, const void *bytes, size_t n) {
    FILE *fp = fopen(path, "r+b");
    AGENT_TEST_ASSERT(fp && !fseek(fp, at, at < 0 ? SEEK_END : SEEK_SET) && fwrite(bytes, 1, n, fp) == n);
    if (fp) fclose(fp);
}

/* A picture is encoded once for each model, and again when its file is damaged. */
static void check_vision_cache(agent_worker *w) {
    const uint8_t a[] = "a picture", b[] = "b picture", bad[13] = "c";
    char err[80], path[200];
    ds4_vision_embedding first = {0}, again = {0};
    encoded = 0;
    AGENT_TEST_ASSERT(!agent_panel_vision_cached(NULL, a, sizeof(a), &first));
    AGENT_TEST_ASSERT(agent_panel_vision_encode(NULL, a, sizeof(a), &first, err, sizeof(err)) && encoded == 1);
    AGENT_TEST_ASSERT(files_in("cache", ".emb", path) == 1 && !files_in("cache", ".tmp", NULL));
    AGENT_TEST_ASSERT(agent_panel_vision_cached(NULL, a, sizeof(a), &again) && encoded == 1);
    AGENT_TEST_ASSERT(again.token_count == 3 && again.width == 30 && again.data != first.data &&
                      !memcmp(again.data, first.data, 12 * sizeof(float)) &&
                      !memcmp(again.fingerprint, first.fingerprint, sizeof(first.fingerprint)));
    ds4_vision_embedding_free(&again);
    AGENT_TEST_ASSERT(!agent_panel_vision_cached(NULL, b, sizeof(b), &again));
    /* One wrong byte in the rows, then a file cut short: gone, both times. */
    for (int cut = 0; cut < 2; cut++) {
        if (cut) AGENT_TEST_ASSERT(!truncate(path, 100));
        else overwrite(path, -7, "x", 1);
        AGENT_TEST_ASSERT(!agent_panel_vision_cached(NULL, a, sizeof(a), &again) && !again.data);
        AGENT_TEST_ASSERT(!files_in("cache", ".emb", NULL));
        ds4_vision_embedding_free(&first);
        AGENT_TEST_ASSERT(agent_panel_vision_encode(NULL, a, sizeof(a), &first, err, sizeof(err)));
    }
    ds4_vision_embedding_free(&first);
    /* Numbers that are not finite are given back and never stored. */
    AGENT_TEST_ASSERT(agent_panel_vision_encode(NULL, bad, sizeof(bad), &first, err, sizeof(err)));
    AGENT_TEST_ASSERT(files_in("cache", ".emb", NULL) == 1);
    ds4_vision_embedding_free(&first);
    /* Another model file is another picture. */
    w->cfg->engine.model_path = "edit.py";
    agent_panel_files_init(w);
    AGENT_TEST_ASSERT(!agent_panel_vision_cached(NULL, a, sizeof(a), &again));
    w->cfg->engine.model_path = "two words.txt";
    agent_panel_files_init(w);
    unlink(path);
}

static bool same_tokens(const ds4_tokens *a, int n, int first) {
    if (a->len != n) return false;
    for (int i = 0; i < n; i++) if (a->v[i] != first + i) return false;
    return true;
}

/* A chat goes to the disk in one piece, with the bytes DwarfStar expects, and a
 * save that fails leaves the one before it. */
static void check_saved_chat(agent_worker *w) {
    const char *path = "cache/chat.kv";
    ds4_tokens tokens = {0}, loaded = {0};
    agent_kv_session_meta meta = {0};
    char sha[41], err[200] = {0}, before[41], after[41];
    char *data;
    size_t len;
    for (int i = 0; i < 40; i++) ds4_tokens_push(&tokens, 100 + i);
    test_sync(NULL, &tokens, NULL, 0);
    AGENT_TEST_ASSERT(agent_kv_save_path(w, path, &tokens, "agent-session", sha, "a title", 5, err, sizeof(err)));
    FILE *fp = fopen(path, "rb");
    ds4_kvstore_entry hdr = {0};
    uint32_t text_bytes = 0;
    AGENT_TEST_ASSERT(fp && ds4_kvstore_read_header(fp, &hdr, &text_bytes));
    AGENT_TEST_ASSERT(hdr.payload_bytes == 160 && hdr.tokens == 40 && hdr.created_at == 5);
    if (fp) fclose(fp);
    live.len = 0;
    AGENT_TEST_ASSERT(agent_kv_load_path(w, path, sha, NULL, 0, &loaded, &meta, err, sizeof(err)));
    AGENT_TEST_ASSERT(same_tokens(&loaded, 40, 100) && !strcmp(meta.title, "a title"));
    AGENT_TEST_ASSERT(!agent_read_file_bytes(path, &data, &len, err, sizeof(err)));
    ds4_kvstore_sha1_bytes_hex(data, len, before);
    free(data);
    /* The engine gives up half way, then the disk is full. */
    struct rlimit room, old;
    getrlimit(RLIMIT_FSIZE, &old);
    signal(SIGXFSZ, SIG_IGN);
    for (int full = 0; full < 2; full++) {
        fail_payload = !full;
        room = old;
        room.rlim_cur = 300;
        if (full) setrlimit(RLIMIT_FSIZE, &room);
        err[0] = 0;
        bool ok = agent_kv_save_path(w, path, &tokens, "agent-session", sha, "another title", 5, err, sizeof(err));
        setrlimit(RLIMIT_FSIZE, &old);
        AGENT_TEST_ASSERT(!ok && err[0] && !files_in("cache", ".tmp", NULL));
        AGENT_TEST_ASSERT(!agent_read_file_bytes(path, &data, &len, err, sizeof(err)));
        ds4_kvstore_sha1_bytes_hex(data, len, after);
        free(data);
        AGENT_TEST_ASSERT(!strcmp(before, after));
    }
    fail_payload = 0;
    unlink(path);
    agent_kv_session_meta_free(&meta);
    ds4_tokens_free(&loaded);
    ds4_tokens_free(&tokens);
}

/* A chat with pictures opens from its state, and from its files when the state
 * is missing, damaged or of another chat. */
static void check_image_state(agent_worker *w) {
    const char *path = "cache/pictures.kv", *state = "cache/pictures.proxima-state";
    char sha[41], err[200] = {0};
    encoded = 0;
    for (int i = 0; i < 9; i++) ds4_tokens_push(&w->transcript, i % 5 < 2 ? 20 + i : 7);
    for (uint32_t i = 0; i < 2; i++) {
        agent_image_file file = {(uint8_t *)xstrdup(i ? "second" : "first"), 6};
        ds4_vision_span span = {.token_start = 2 + 5 * i};
        test_encode(NULL, file.data, 6, &span.embedding, NULL, 0);
        if (!i) agent_images_append(&w->images, span, file);
        else { /* The last picture ends the chat. */
            w->transcript.len = 7;
            for (int k = 0; k < 3; k++) ds4_tokens_push(&w->transcript, 7);
            agent_images_append(&w->images, span, file);
        }
    }
    ds4_tokens chat = {0}, loaded = {0};
    ds4_tokens_copy(&chat, &w->transcript);
    synced = 0;
    AGENT_TEST_ASSERT(agent_kv_save_path(w, path, &w->transcript, "agent-session", sha, "a title", 5, err, sizeof(err)));
    AGENT_TEST_ASSERT(synced == 1 && !access(state, R_OK) && !files_in("cache", ".tmp", NULL));
    /* 0: the pictures are not stored yet. 1: they are. 2 to 4: a state that is
     * damaged, cut short or gone. 5: one with a wrong count of its bytes. */
    for (int round = 0; round < 6; round++) {
        if (round == 2) overwrite(state, 20, "z", 1);
        if (round == 3) AGENT_TEST_ASSERT(!truncate(state, 70));
        if (round == 4) unlink(state);
        if (round == 5) overwrite(state, 48, "\x01", 1);
        agent_kv_session_meta meta = {0};
        live.len = 0; live_images = 0; synced = 0; encoded = 0;
        said_start();
        bool ok = agent_kv_load_path(w, path, sha, NULL, 0, &loaded, &meta, err, sizeof(err));
        const char *text = said_end();
        if (!ok) fprintf(stderr, "round %d: %s\n", round, err);
        AGENT_TEST_ASSERT(ok && agent_tokens_equal(&loaded, &chat) && agent_tokens_equal(&live, &chat));
        AGENT_TEST_ASSERT(meta.images.count == 2 && live_images == 2);
        AGENT_TEST_ASSERT(encoded == (round ? 0 : 2) && synced == (round > 1));
        AGENT_TEST_ASSERT(!!strstr(text, "+PROXIMA_REREAD 0 2 10\n") == !round);
        AGENT_TEST_ASSERT(!!strstr(text, "+PROXIMA_REREAD 2 2 10\n") == (round > 1));
        agent_kv_session_meta_free(&meta);
        /* Written again for the next round. */
        if (round) agent_panel_state_save(w, path, &w->transcript);
    }
    /* The same tokens with another picture are another chat. */
    w->images.spans[1].embedding.fingerprint[0]++;
    AGENT_TEST_ASSERT(!agent_panel_state_load(w, path, &w->transcript, &w->images));
    w->images.spans[1].embedding.fingerprint[0]--;
    w->images.spans[1].token_start--;
    AGENT_TEST_ASSERT(!agent_panel_state_load(w, path, &w->transcript, &w->images));
    w->images.spans[1].token_start++;
    AGENT_TEST_ASSERT(agent_panel_state_load(w, path, &w->transcript, &w->images));
    /* A state that cannot be written is no reason to lose the chat. */
    fail_payload = 1;
    said_start();
    AGENT_TEST_ASSERT(agent_kv_save_path(w, path, &w->transcript, "agent-session", sha, "a title", 5, err, sizeof(err)));
    AGENT_TEST_ASSERT(strstr(said_end(), "image chat state not saved: no room for the state"));
    AGENT_TEST_ASSERT(access(state, F_OK) && !access(path, R_OK));
    fail_payload = 0;
    agent_images_free(&w->images);
    ds4_tokens_free(&w->transcript);
    ds4_tokens_free(&chat);
    ds4_tokens_free(&loaded);
}

/* Two words, a picture, two words, a picture and a word. */
static void picture_chat(ds4_tokens *tokens, uint32_t starts[2]) {
    static const int words[] = {20, 21, 25, 26, 29};
    for (int i = 0; i < 5; i++) {
        if (i == 2 || i == 4) {
            starts[i / 4] = (uint32_t)tokens->len;
            for (int k = 0; k < patches; k++) ds4_tokens_push(tokens, 7);
        }
        ds4_tokens_push(tokens, words[i]);
    }
}

/* A chat saved when the engine made another number of tokens of its pictures:
 * they take the size they have now, and the words around them stay. */
static void check_resized_pictures(agent_worker *w) {
    const char *path = "cache/resized.kv", *state = "cache/resized.proxima-state";
    char sha[41], err[200] = {0}, stored[200];
    uint32_t starts[2];
    picture_chat(&w->transcript, starts);
    for (int i = 0; i < 2; i++) {
        agent_image_file file = {(uint8_t *)xstrdup(i ? "size b" : "size a"), 7};
        ds4_vision_span span = {.token_start = starts[i]};
        test_encode(NULL, file.data, 7, &span.embedding, NULL, 0);
        agent_images_append(&w->images, span, file);
    }
    AGENT_TEST_ASSERT(agent_kv_save_path(w, path, &w->transcript, "agent-session", sha, "a title", 5, err, sizeof(err)));
    static const int sizes[] = {3, 5, 2}; /* As saved, more, fewer. */
    for (int round = 0; round < 3; round++) {
        patches = sizes[round];
        ds4_tokens expected = {0}, loaded = {0};
        agent_kv_session_meta meta = {0};
        picture_chat(&expected, starts);
        live.len = 0; live_images = 0; synced = 0; encoded = 0;
        said_start();
        bool ok = agent_kv_load_path(w, path, sha, NULL, 0, &loaded, &meta, err, sizeof(err));
        said_end();
        if (!ok) fprintf(stderr, "%d tokens for each picture: %s\n", patches, err);
        AGENT_TEST_ASSERT(ok && agent_tokens_equal(&loaded, &expected) && agent_tokens_equal(&live, &expected));
        AGENT_TEST_ASSERT(meta.images.count == 2 && live_images == 2 && encoded == 2);
        for (int i = 0; ok && i < 2; i++)
            AGENT_TEST_ASSERT(meta.images.spans[i].token_start == starts[i] &&
                              meta.images.spans[i].embedding.token_count == (uint32_t)patches);
        AGENT_TEST_ASSERT(synced == (round > 0)); /* The saved state is only for the saved size. */
        agent_kv_session_meta_free(&meta);
        ds4_tokens_free(&expected);
        ds4_tokens_free(&loaded);
        while (files_in("cache", ".emb", stored)) unlink(stored); /* Another encoder. */
    }
    patches = 3;
    unlink(path);
    unlink(state);
    agent_images_free(&w->images);
    ds4_tokens_free(&w->transcript);
}

/* A new chat keeps nothing of the one before it. */
static void check_new_chat(agent_worker *w) {
    const char *note = "[This call and its result are the same as the last ";
    expect(run_json(w, "list", "{\"path\":\".\"}"), "edit.py", NULL);
    expect(run_json(w, "list", "{\"path\":\".\"}"), note, NULL);
    expect(run_json(w, "read", "{\"path\":\"two words.txt\"}"), "lines 1-120", NULL);
    expect(run_json(w, "bash", "{\"command\":\"echo $$ > job.pid; sleep 60\",\"refresh_sec\":1}"), "job=", NULL);
    char err[80], *pid = NULL;
    size_t len = 0;
    AGENT_TEST_ASSERT(w->bash_jobs && w->more_valid && !agent_read_file_bytes("job.pid", &pid, &len, err, sizeof(err)));
    ds4_tokens_push(&w->transcript, 900);
    said_start();
    bool ok = agent_panel_new_chat(w, true);
    const char *text = said_end();
    AGENT_TEST_ASSERT(ok && !strstr(text, "+PROXIMA_SAVED")); /* Nothing was said in this chat. */
    AGENT_TEST_ASSERT(w->transcript.len == 3 && w->transcript.v[0] == 1 && agent_tokens_equal(&live, &w->transcript));
    AGENT_TEST_ASSERT(!w->bash_jobs && !w->next_bash_job_id && !w->more_valid && !w->more_path[0]);
    AGENT_TEST_ASSERT(pid && kill((pid_t)atoi(pid), 0) != 0 && errno == ESRCH);
    free(pid);
    agent_tool_call more = {.name = xstrdup("more")};
    char *result = agent_tool_more(w, &more);
    AGENT_TEST_ASSERT(!strstr(result, "file contents"));
    free(result);
    agent_tool_call_free(&more);
    expect(run_json(w, "list", "{\"path\":\".\"}"), "edit.py", note);
}

/* A summary on request: the agent is at work from the moment it is asked, so it
 * cannot say that it is ready before the worker begins. */
static void check_compact(agent_worker *w) {
    const bool initialized = w->initialized, activity = w->user_activity;
    const agent_worker_state state = w->status.state;
    w->initialized = true;
    w->status.state = AGENT_WORKER_IDLE;
    w->user_activity = false;
    agent_panel_compact(w);
    AGENT_TEST_ASSERT(worker_is_idle(w) && !w->compact_requested); /* Nothing was said yet. */
    w->user_activity = true;
    const int from = agent_panel_compact_from(w), before = w->transcript.len;
    AGENT_TEST_ASSERT(from > 456 && before < from);
    agent_panel_compact(w);
    AGENT_TEST_ASSERT(worker_is_idle(w) && !w->compact_requested); /* Too short to gain. */
    while (w->transcript.len <= from) ds4_tokens_push(&w->transcript, 900);
    agent_panel_compact(w);
    AGENT_TEST_ASSERT(!worker_is_idle(w) && worker_take_compact_requested(w));
    w->transcript.len = before;
    w->initialized = initialized;
    w->user_activity = activity;
    w->status.state = state;
}

/* Markers are whole lines, also the longest one. */
static void check_round_marker(void) {
    said_start();
    agent_panel_round(3, 111487, 111000, 1234.4, 256, 9999.6);
    agent_noninteractive_marker("+PROXIMA_NEW");
    AGENT_TEST_ASSERT(!strcmp(said_end(), "+PROXIMA_ROUND 3 111487 111000 1234 256 10000\n+PROXIMA_NEW\n"));
}

/* Opening a chat with pictures says how many there are before each one that has
 * to be encoded, and reads the same tokens as before. */
static void check_reread(void) {
    FILE *session = tmpfile(), *said = tmpfile();
    if (!session || !said) exit(1);
    const uint32_t stream[] = {1, 2, UINT32_MAX, 3, 4, 0x04030201, 5, UINT32_MAX, 3, 4, 0x04030201};
    for (size_t i = 0; i < sizeof(stream) / sizeof(stream[0]); i++) agent_put_u32(session, stream[i]);
    rewind(session);
    AGENT_TEST_ASSERT(agent_panel_count_pictures(session, 9) == 2 && ftello(session) == 0);
    ds4_tokens tokens = {0};
    agent_images images = {0};
    char err[80] = {0}, text[400] = {0};
    fflush(stderr);
    int console = dup(STDERR_FILENO);
    dup2(fileno(said), STDERR_FILENO);
    bool ok = agent_read_image_session(session, NULL, 9, &tokens, &images, err, sizeof(err));
    fflush(stderr);
    dup2(console, STDERR_FILENO);
    close(console);
    rewind(said);
    AGENT_TEST_ASSERT(fread(text, 1, sizeof(text) - 1, said) > 0);
    AGENT_TEST_ASSERT(ok && tokens.len == 9 && images.count == 2);
    AGENT_TEST_ASSERT(!strcmp(text, "+PROXIMA_REREAD 0 2 9\n+PROXIMA_REREAD 1 2 9\n"));
    agent_images_free(&images);
    ds4_tokens_free(&tokens);
    fclose(session);
    fclose(said);
}

/* Whether the random number of this state falls on this token, when the tokens
 * that pass min-p stand in a row, each as wide as its probability. The sums of
 * the engine are floats, so the edges have a little room. */
static bool chosen(const float *logits, int n, float temperature, float min_p, uint64_t state, int token) {
    double max = -1e30, sum = 0.0, before = 0.0, width = -1.0;
    for (int i = 0; i < n; i++) if (logits[i] > max) max = logits[i];
    for (int i = 0; i < n; i++) {
        const double p = exp((logits[i] - max) / temperature);
        if (i == token) { before = sum; width = p; }
        if (p >= min_p) sum += p;
    }
    /* sample_rng_f32 */
    state ^= state >> 12; state ^= state << 25; state ^= state >> 27;
    const double at = (double)((state * 2685821657736338717ULL) >> 40) / 16777216.0 * sum, room = 1e-3 * sum;
    return width >= min_p * 0.9999 && at >= before - room && at <= before + width + room;
}

/* Leaving blocks of the vocabulary out must not change the choice. */
static void check_sampling(void) {
    enum { VOCAB = 131072 };
    float *logits = malloc(VOCAB * sizeof(*logits));
    AGENT_TEST_ASSERT(logits);
    uint64_t seed = 7;
    for (int t = 0; t < 240; t++) {
        const int n = t % 4 ? VOCAB : VOCAB - 777;
#define NEXT (seed = seed * 6364136223846793005ULL + 1442695040888963407ULL, (float)(seed >> 40) / 16777216.0f)
        const float spread = 1.0f + 12.0f * NEXT;
        for (int i = 0; i < n; i++) logits[i] = spread * NEXT;
        /* From one sure token to a few dozens in doubt, some of them equal. */
        for (int i = 0, many = t % 40; i < many; i++) logits[(int)(NEXT * n)] = spread + (float)(i / 3) * 0.7f;
#undef NEXT
        const float temperature = t % 3 ? 0.7f : 1.0f, min_p = t % 5 ? 0.005f : 0.05f;
        uint64_t state = seed;
        const int token = ds4_sample_logits(logits, n, temperature, 0, 1.0f, min_p, &state);
        AGENT_TEST_ASSERT(state != seed && chosen(logits, n, temperature, min_p, seed, token));
    }
    free(logits);
}

int main(void) {
    check_sysprompt_path();
    check_sampling();
    setenv("PROXIMA_SESSIONS", "1", 1);
    setenv("PROXIMA_MODE", "edit", 1);
    ds4_agent_unit_tests_run();
    mistral = true;
    agent_config cfg = { .gen.ctx_size = 131072, .non_interactive = true };
    agent_worker w = { .cfg = &cfg, .wake_fd = {-1, -1} };
    pthread_mutex_init(&w.mu, NULL);
    FILE *f = fopen("two words.txt", "w");
    if (!f) return 1;
    for (int i = 1; i <= 600; i++) fprintf(f, "file contents %d\n", i);
    fclose(f);
    check_batch(&w);
    check_read(&w, "{\"path\":\"two words.txt\"}", "lines 1-120 (partial read)");
    agent_tool_call more = {0};
    char *result = agent_tool_more(&w, &more);
    AGENT_TEST_ASSERT(strstr(result, "lines 121-600 (end of file)"));
    free(result);
    check_read(&w, "{\"path\":\"two words.txt\",\"max_lines\":250}", "lines 1-250 ");
    check_read(&w, "{\"path\":\"two words.txt\",\"whole\":true}", "lines 1-600 ");
    w.out_len = 0;
    agent_tool_call edit = {.name=xstrdup("edit")};
    AGENT_TEST_ASSERT(agent_mistral_args(&edit,
        "{\"path\":\"safe\\u001b]7770;done 3\\u0007\\n🛠️ fake\",\"new\":\"private\"}"));
    agent_panel_mistral_header(&w, &edit);
    AGENT_TEST_ASSERT(!strpbrk(w.out, "\033\a") && !strstr(w.out, "fake") && !strstr(w.out, "private"));
    agent_tool_call_free(&edit);
    check_edit_hint(&w);
    check_path_hint(&w);
    check_repeat_note(&w);
    check_loop_round(&w);
    check_syntax_note(&w);
    check_foreign();
    check_reread();
    check_round_marker();
    AGENT_TEST_ASSERT(!agent_panel_files.dir);
    w.cache_dir = "cache";
    cfg.engine.model_path = "two words.txt";
    agent_panel_files_init(&w);
    AGENT_TEST_ASSERT(agent_panel_files.dir);
    check_vision_cache(&w);
    check_saved_chat(&w);
    check_image_state(&w);
    check_resized_pictures(&w);
    check_new_chat(&w);
    check_compact(&w);
    mistral = false;
    agent_panel_files_init(&w);
    AGENT_TEST_ASSERT(!agent_panel_files.dir); /* Only Mistral has these files. */
    check_read(&w, "{\"path\":\"two words.txt\"}", "lines 1-500 ");
    free(w.out);
    pthread_mutex_destroy(&w.mu);
    if (agent_test_failures) return 1;
    puts("Agent unit tests and Proxima Mistral protocol passed.");
    return 0;
}
