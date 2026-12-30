/* Attention of Mistral's image encoder. One SIMD group works on four queries of
 * a head and shares each key and value among them, without changing the order of
 * the sums. From pull request 1464 of DwarfStar, by mvid (MIT). */
template<uint N, uint Groups = 1>
kernel void proxima_m5_vis_attend(
        constant uint2 &shape, device const float4 *q, device const float4 *k,
        device const float4 *v, device float4 *out,
        uint2 tg [[threadgroup_position_in_grid]], ushort lane [[thread_index_in_simdgroup]],
        ushort sg [[simdgroup_index_in_threadgroup]]) {
    const uint first = (Groups == 1 ? tg.x : tg.x * Groups + sg) * N;
    if (Groups > 1 && first >= shape.x) return;
    const uint stride = shape.y * 32, base = tg.y * 32 + lane;
    float4 query[N], acc[N] = {};
    float mx[N], den[N] = {};
    #pragma unroll
    for (uint i = 0; i < N; i++) {
        query[i] = q[min(first + i, shape.x - 1) * stride + base];
        mx[i] = -INFINITY;
    }
    for (uint j = 0; j < shape.x; j++) {
        const uint b = j * stride + base;
        const float4 key = k[b], value = v[b];
        #pragma unroll
        for (uint i = 0; i < N; i++) {
            const float score = simd_sum(dot(query[i], key)) * rsqrt(128.0f);
            const float next = max(mx[i], score), old = exp(mx[i]-next), prob = exp(score-next);
            acc[i] = acc[i]*old + prob*value;
            den[i] = den[i]*old + prob;
            mx[i] = next;
        }
    }
    #pragma unroll
    for (uint i = 0; i < N; i++) {
        if (first + i < shape.x) out[(first + i) * stride + base] = acc[i] / den[i];
    }
}

typedef decltype(proxima_m5_vis_attend<4>) proxima_m5_vis_attend_t;
template [[host_name("kernel_proxima_m5_vis_attend4")]] kernel proxima_m5_vis_attend_t proxima_m5_vis_attend<4>;
template [[host_name("kernel_proxima_m5_vis_attend16")]] kernel proxima_m5_vis_attend_t proxima_m5_vis_attend<4, 4>;
