/* Attention of Mistral's image encoder, 32 queries of one head per threadgroup.
 * Its four simdgroups share each tile of 32 keys and values, so every tile is
 * read from memory once instead of 32 times. Products and sums use FP32. */
kernel void kernel_proxima_m5_vis_attend(
        constant uint2 &shape, device const float4 *q, device const float4 *k,
        device const float4 *v, device float *out,
        uint2 tg [[threadgroup_position_in_grid]], ushort sg [[simdgroup_index_in_threadgroup]],
        ushort lane [[thread_index_in_simdgroup]], ushort thread_id [[thread_index_in_threadgroup]]) {
    threadgroup float4 tile[2048];
    threadgroup float *keys = (threadgroup float *)tile, *values = keys + 4096;
    const short quad = lane / 4;
    const uint col = (quad & 2) * 2 + (lane % 2) * 2, line = (quad & 4) + ((lane / 2) % 4);
    const uint rows = shape.x, width = shape.y * 32, head = tg.y * 32;
    const uint first = tg.x * 32;
    for (uint i = thread_id; i < 1024; i += 128)
        tile[i] = q[min(first + i / 32, rows - 1) * width + head + i % 32];
    threadgroup_barrier(mem_flags::mem_threadgroup);
    simdgroup_float8x8 query[16], acc[16];
    for (uint d = 0; d < 16; d++) {
        simdgroup_load(query[d], keys + sg * 1024 + d * 8, 128, 0, false);
        acc[d] = make_filled_simdgroup_matrix<float, 8>(0.0f);
    }
    const float scale = rsqrt(128.0f);
    float maximum = -FLT_MAX, sum = 0;
    for (uint start = 0; start < rows; start += 32) {
        threadgroup_barrier(mem_flags::mem_threadgroup);
        for (uint i = thread_id; i < 1024; i += 128) {
            const uint at = min(start + i / 32, rows - 1) * width + head + i % 32;
            tile[i] = k[at];
            tile[i + 1024] = v[at];
        }
        threadgroup_barrier(mem_flags::mem_threadgroup);
        simdgroup_float8x8 p[4];
        float m = maximum;
        for (uint b = 0; b < 4; b++) {
            p[b] = make_filled_simdgroup_matrix<float, 8>(0.0f);
            for (uint d = 0; d < 16; d++) {
                simdgroup_float8x8 kt;
                simdgroup_load(kt, keys + b * 1024 + d * 8, 128, 0, true);
                simdgroup_multiply_accumulate(p[b], query[d], kt, p[b]);
            }
            for (uint i = 0; i < 2; i++) {
                p[b].thread_elements()[i] *= scale;
                if (start + b * 8 + col + i < rows) m = max(m, p[b].thread_elements()[i]);
            }
        }
        /* The four lanes that share a row differ in bits 0 and 3. */
        m = max(m, simd_shuffle_xor(m, 1));
        m = max(m, simd_shuffle_xor(m, 8));
        const float old = start ? exp(maximum - m) : 0.0f;
        float block = 0;
        maximum = m;
        for (uint b = 0; b < 4; b++) {
            for (uint i = 0; i < 2; i++) {
                const float w = start + b * 8 + col + i < rows ? exp(p[b].thread_elements()[i] - m) : 0.0f;
                p[b].thread_elements()[i] = w;
                block += w;
            }
        }
        block += simd_shuffle_xor(block, 1);
        block += simd_shuffle_xor(block, 8);
        sum = sum * old + block;
        for (uint d = 0; d < 16; d++) {
            acc[d].thread_elements()[0] *= old;
            acc[d].thread_elements()[1] *= old;
            for (uint b = 0; b < 4; b++) {
                simdgroup_float8x8 value;
                simdgroup_load(value, values + b * 1024 + d * 8, 128, 0, false);
                simdgroup_multiply_accumulate(acc[d], p[b], value, acc[d]);
            }
        }
    }
    const uint row = first + sg * 8 + line;
    if (row < rows) {
        const uint base = (row * width + head) * 4 + col;
        for (uint d = 0; d < 16; d++) {
            out[base + d * 8] = acc[d].thread_elements()[0] / sum;
            out[base + d * 8 + 1] = acc[d].thread_elements()[1] / sum;
        }
    }
}
