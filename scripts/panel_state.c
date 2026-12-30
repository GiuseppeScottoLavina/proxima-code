/* Saved chats of the panel. build_interrupt.py puts this file in front of
 * agent_read_image_session: it is not compiled on its own.
 *
 * DwarfStar saves a chat with pictures as its tokens and the original files, so
 * opening it runs the image encoder on every picture and reads every token
 * again: minutes for a long chat. Two files next to the saved chats avoid that
 * for Mistral, and DwarfStar's own file does not change:
 *
 * - vision.proxima-<key>.emb: what the encoder made of one picture. The key
 *   covers the bytes of the picture, the model files and the encoder's code.
 * - <chat>.proxima-state: the state of the model after the last token of the
 *   chat. It holds a digest of the model files, of every token and of every
 *   picture with its position, and serves only the exact same chat.
 *
 * Anything that does not match is left out, and DwarfStar's way goes on. */

/* Set at the start of a panel session with Mistral, empty otherwise. */
static struct { char *dir, *model; } agent_panel_files;

static void agent_panel_files_init(agent_worker *w) {
    free(agent_panel_files.dir);
    free(agent_panel_files.model);
    memset(&agent_panel_files, 0, sizeof(agent_panel_files));
    if (!getenv("PROXIMA_SESSIONS") || !w->cache_dir || !ds4_engine_is_mistral5(w->engine) ||
        ds4_tp_enabled(&w->cfg->engine.tp) ||
        w->cfg->engine.distributed.role != DS4_DISTRIBUTED_NONE) return;
    agent_buf b = {0};
    const char *paths[] = {w->cfg->engine.model_path, w->cfg->engine.vision_path};
    for (int i = 0; i < 2; i++) {
        struct stat st;
        char note[80] = "\n";
        if (paths[i]) agent_buf_puts(&b, paths[i]);
        if (paths[i] && !stat(paths[i], &st))
            snprintf(note, sizeof(note), " %lld %lld\n", (long long)st.st_size, (long long)st.st_mtime);
        agent_buf_puts(&b, note);
    }
    agent_panel_files.model = agent_buf_take(&b);
    agent_panel_files.dir = xstrdup(w->cache_dir);
}

/* A temporary file next to path; agent_panel_commit gives it its name. */
static FILE *agent_panel_temporary(const char *path, char *tmp, size_t size) {
    if ((size_t)snprintf(tmp, size, "%s.tmp.XXXXXX", path) >= size) return NULL;
    int fd = mkstemp(tmp);
    if (fd < 0) return NULL;
    FILE *fp = fdopen(fd, "wb");
    if (!fp) {
        close(fd);
        unlink(tmp);
    }
    return fp;
}

static bool agent_panel_commit(FILE *fp, bool ok, const char *tmp, const char *path) {
    ok = fflush(fp) == 0 && ok;
    ok = fclose(fp) == 0 && ok;
    ok = ok && rename(tmp, path) == 0;
    if (!ok) unlink(tmp);
    return ok;
}

/* --- What the encoder made of a picture ---------------------------------- */

#define AGENT_PANEL_VISION_MAGIC 0x3153495658505249ULL
#define AGENT_PANEL_VISION_ROWS 65536u

typedef struct {
    uint64_t magic, sum;
    uint32_t width_of_row, token_count, layout, grid_width, grid_height;
    uint32_t width, height, content_width, content_height, zero;
    uint8_t fingerprint[32];
} agent_panel_vision_header;

static bool agent_panel_vision_path(const uint8_t *data, size_t len, char *path, size_t size) {
    if (!agent_panel_files.dir) return false;
    agent_buf b = {0};
    agent_buf_puts(&b, AGENT_PANEL_ENCODER "\n");
    agent_buf_puts(&b, agent_panel_files.model);
    agent_buf_append(&b, (const char *)data, len);
    char key[41];
    ds4_kvstore_sha1_bytes_hex(b.ptr, b.len, key);
    free(b.ptr);
    return (size_t)snprintf(path, size, "%s/vision.proxima-%s.emb", agent_panel_files.dir, key) < size;
}

/* A checksum of the rows. False when a number is not finite. */
static bool agent_panel_vision_sum(const float *data, size_t count, uint64_t *sum) {
    uint64_t h = 1469598103934665603ULL;
    bool finite = true;
    for (size_t i = 0; i < count; i++) {
        uint32_t word;
        memcpy(&word, data + i, sizeof(word));
        finite = finite && (word & 0x7f800000u) != 0x7f800000u;
        h = (h ^ word) * 1099511628211ULL;
    }
    *sum = h;
    return finite;
}

static bool agent_panel_vision_cached(ds4_engine *engine, const uint8_t *data, size_t len,
                                      ds4_vision_embedding *out) {
    char path[PATH_MAX];
    if (!agent_panel_vision_path(data, len, path, sizeof(path))) return false;
    FILE *fp = fopen(path, "rb");
    if (!fp) return false;
    agent_panel_vision_header h;
    uint64_t left = 0, sum = 0;
    const uint32_t row = (uint32_t)ds4_engine_embd_dim(engine);
    float *rows = NULL;
    bool ok = fread(&h, 1, sizeof(h), fp) == sizeof(h) && h.magic == AGENT_PANEL_VISION_MAGIC &&
              h.width_of_row == row && h.token_count && h.token_count <= AGENT_PANEL_VISION_ROWS &&
              agent_fp_remaining(fp, &left) && left == (uint64_t)h.token_count * row * sizeof(float);
    if (ok) {
        rows = malloc((size_t)left);
        ok = rows && fread(rows, 1, (size_t)left, fp) == left &&
             agent_panel_vision_sum(rows, (size_t)h.token_count * row, &sum) && sum == h.sum;
    }
    fclose(fp);
    if (!ok) {
        free(rows);
        unlink(path);
        return false;
    }
    *out = (ds4_vision_embedding){
        .data = rows, .token_count = h.token_count, .layout = h.layout,
        .grid_width = h.grid_width, .grid_height = h.grid_height, .width = h.width, .height = h.height,
        .content_width = h.content_width, .content_height = h.content_height,
    };
    memcpy(out->fingerprint, h.fingerprint, sizeof(out->fingerprint));
    utimes(path, NULL); /* Recently used: the extension removes the oldest. */
    return true;
}

static int agent_panel_vision_encode(ds4_engine *engine, const uint8_t *data, size_t len,
                                     ds4_vision_embedding *out, char *err, size_t err_len) {
    const int encoded = ds4_engine_vision_encode_memory(engine, data, len, out, err, err_len);
    char path[PATH_MAX], tmp[PATH_MAX];
    if (!encoded || !out->data || out->token_count > AGENT_PANEL_VISION_ROWS ||
        !agent_panel_vision_path(data, len, path, sizeof(path))) return encoded;
    const uint32_t row = (uint32_t)ds4_engine_embd_dim(engine);
    agent_panel_vision_header h = {
        .magic = AGENT_PANEL_VISION_MAGIC, .width_of_row = row, .token_count = out->token_count,
        .layout = out->layout, .grid_width = out->grid_width, .grid_height = out->grid_height,
        .width = out->width, .height = out->height,
        .content_width = out->content_width, .content_height = out->content_height,
    };
    memcpy(h.fingerprint, out->fingerprint, sizeof(h.fingerprint));
    const size_t count = (size_t)out->token_count * row;
    if (!agent_panel_vision_sum(out->data, count, &h.sum) || !agent_mkdir_p(agent_panel_files.dir)) return encoded;
    FILE *fp = agent_panel_temporary(path, tmp, sizeof(tmp));
    if (fp) agent_panel_commit(fp, fwrite(&h, 1, sizeof(h), fp) == sizeof(h) &&
                                   fwrite(out->data, sizeof(float), count, fp) == count, tmp, path);
    return encoded;
}

/* --- The state of the model for a chat with pictures ----------------------- */

static const char agent_panel_state_magic[8] = {'P', 'X', 'S', 'T', 'A', 'T', 'E', '1'};

static bool agent_panel_state_path(const char *chat, char *path, size_t size) {
    size_t len = strlen(chat);
    if (!agent_panel_files.dir || len < 3 || strcmp(chat + len - 3, ".kv")) return false;
    return (size_t)snprintf(path, size, "%.*s.proxima-state", (int)(len - 3), chat) < size;
}

static void agent_panel_state_digest(const ds4_tokens *tokens, const agent_images *images, char out[41]) {
    agent_buf b = {0};
    agent_buf_puts(&b, agent_panel_files.model);
    agent_buf_append(&b, (const char *)tokens->v, (size_t)tokens->len * sizeof(tokens->v[0]));
    for (size_t i = 0; i < images->count; i++) {
        const ds4_vision_span *span = &images->spans[i];
        agent_buf_append(&b, (const char *)&span->token_start, sizeof(span->token_start));
        agent_buf_append(&b, (const char *)&span->embedding.token_count, sizeof(span->embedding.token_count));
        agent_buf_append(&b, (const char *)span->embedding.fingerprint, sizeof(span->embedding.fingerprint));
    }
    ds4_kvstore_sha1_bytes_hex(b.ptr, b.len, out);
    free(b.ptr);
}

/* The engine writes a payload from front to back, and its size is known only
 * then. DwarfStar writes it to /tmp, measures it and copies it into the saved
 * chat; written in place, a chat reaches the disk once instead of twice. */
static bool agent_panel_write_payload(agent_worker *w, FILE *fp, uint64_t *bytes, char *err, size_t err_len) {
    const off_t start = ftello(fp);
    if (start < 0 || ds4_session_save_payload(w->session, fp, err, err_len) != 0) return false;
    const off_t end = ftello(fp);
    if (end <= start) return false;
    *bytes = (uint64_t)(end - start);
    return true;
}

/* The payload of a session split over several machines is not only here. */
static bool agent_panel_direct_payload(agent_worker *w) {
    return getenv("PROXIMA_SESSIONS") && !ds4_tp_enabled(&w->cfg->engine.tp) &&
           w->cfg->engine.distributed.role == DS4_DISTRIBUTED_NONE;
}

static void agent_panel_state_save(agent_worker *w, const char *chat, const ds4_tokens *tokens) {
    char path[PATH_MAX], tmp[PATH_MAX], err[160] = {0};
    if (!agent_panel_state_path(chat, path, sizeof(path))) return;
    bool ok = tokens->len < agent_worker_effective_ctx_size(w) &&
              agent_worker_sync_tokens(w, tokens, &w->images, false, err, sizeof(err)) == 0 &&
              agent_tokens_equal(ds4_session_tokens(w->session), tokens);
    FILE *fp = ok ? agent_panel_temporary(path, tmp, sizeof(tmp)) : NULL;
    if (fp) {
        char digest[41];
        uint64_t bytes = 0;
        agent_panel_state_digest(tokens, &w->images, digest);
        ok = fwrite(agent_panel_state_magic, 1, 8, fp) == 8 && fwrite(digest, 1, 40, fp) == 40 &&
             fwrite(&bytes, 1, sizeof(bytes), fp) == sizeof(bytes) &&
             agent_panel_write_payload(w, fp, &bytes, err, sizeof(err)) &&
             fseeko(fp, 48, SEEK_SET) == 0 && fwrite(&bytes, 1, sizeof(bytes), fp) == sizeof(bytes);
        ok = agent_panel_commit(fp, ok, tmp, path);
    } else ok = false;
    if (ok) return;
    /* The chat itself is saved: only its next opening takes longer. */
    unlink(path);
    fprintf(stderr, "ds4-agent: image chat state not saved: %s\n", err[0] ? err : strerror(errno));
}

/* True when the session holds the state after the last of these tokens. */
static bool agent_panel_state_load(agent_worker *w, const char *chat, const ds4_tokens *tokens,
                                   const agent_images *images) {
    char path[PATH_MAX], head[48], digest[41], err[160] = {0};
    if (!images->count || !agent_panel_state_path(chat, path, sizeof(path))) return false;
    FILE *fp = fopen(path, "rb");
    if (!fp) return false;
    uint64_t bytes = 0, left = 0;
    const double started = now_sec();
    agent_panel_state_digest(tokens, images, digest);
    bool ok = fread(head, 1, sizeof(head), fp) == sizeof(head) &&
              fread(&bytes, 1, sizeof(bytes), fp) == sizeof(bytes) &&
              !memcmp(head, agent_panel_state_magic, 8) && !memcmp(head + 8, digest, 40) &&
              agent_fp_remaining(fp, &left) && bytes && left == bytes;
    if (ok) {
        ok = ds4_session_load_payload(w->session, fp, bytes, err, sizeof(err)) == 0 &&
             agent_tokens_equal(ds4_session_tokens(w->session), tokens);
        /* The engine keeps which pictures the state has seen, and compares them. */
        if (ok) ds4_session_set_test_images(w->session, images->spans, images->count);
        else ds4_session_invalidate(w->session);
    }
    fclose(fp);
    if (ok) fprintf(stderr, "ds4-agent: image chat state restored in %.0f ms\n", (now_sec() - started) * 1000.0);
    else fprintf(stderr, "ds4-agent: image chat state not usable%s%s\n", err[0] ? ": " : "", err);
    return ok;
}

