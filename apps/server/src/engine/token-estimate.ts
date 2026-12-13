/**
 * 提示词 token 的保守估算。
 *
 * 仓库里没有 tokenizer 依赖，预算与展示只需要一个稳定的量级估计，所以用固定
 * 规则：CJK 字符（含中日韩、全角标点）按 1 token 计，其余字符按 4 字符 1 token
 * 计，最后向上取整。结果只用于分段报告与降级判断，不用于计费。
 */

/** CJK 与全角字符范围：足够覆盖中文技能正文与常见全角标点。 */
const CJK = /[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/;

/** 估算一段文本的 token 数；空串为 0。 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const char of text) {
    if (CJK.test(char)) cjk += 1;
    else other += 1;
  }
  return cjk + Math.ceil(other / 4);
}
