// Retain only user assertions. A question is useful as a recall query, but is
// not evidence for the answer that Hindsight may otherwise infer from it.
const instruction =
  /^(?:请(?:先)?(?:用|使用|调用|搜索|检索|查找|查询)|先(?:用|使用|调用|搜索|检索|查找|查询)|请(?:根据.{0,30})?(?:回答|告诉|只(?:写|说|输出|回复))|只(?:回答|写|说|输出|回复)|(?:不|不要)(?:调用|使用)|麻烦(?:回答|告诉)|帮我(?:回答|查))/u;
const question =
  /[？?]|(?:是什么|有哪些|有多少|为什么|怎么|如何|是否|能否|可否|吗|么|哪(?:个|些|里|位|种))\s*[。.!！]?$/u;

export function assertedObservation(text: string): string {
  return (text.match(/[^。！？!?\n]+[。！？!?]?/gu) ?? [])
    .map((part) => part.trim())
    .filter(
      (part) =>
        /[\p{L}\p{N}]/u.test(part) &&
        !question.test(part) &&
        !instruction.test(part),
    )
    .join("\n");
}
