/* The batched BF16 product with its tiles in F32. A half cannot hold every
 * activation: the last SwiGLU of the Mistral 5 image encoder goes above 65504.
 * From pull request 1440 of DwarfStar, by a-ratz (MIT). */
typedef decltype(kernel_mul_mm<
        float, float4x4, simdgroup_float8x8,
        float, float2x4, simdgroup_float8x8,
        glm53_bf16_block16, 1, glm53_dequantize_bf16,
        float, float4x4, float, float2x4>) proxima_mul_mm_bf16_t;

template [[host_name("kernel_proxima_mul_mm_bf16_f32")]]
kernel proxima_mul_mm_bf16_t kernel_mul_mm<
        float, float4x4, simdgroup_float8x8,
        float, float2x4, simdgroup_float8x8,
        glm53_bf16_block16, 1, glm53_dequantize_bf16,
        float, float4x4, float, float2x4>;
