const SELECTION_LINE = /\n\nSelected (skills|connectors):\s*([^\n]*)/g;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 去掉客户端附加在消息末尾的技能 / 连接器隐藏标记行。 */
export function withoutSelectionLines(content: string): string {
  return content.replace(SELECTION_LINE, "").trimEnd();
}

/** 格式化消息 / 会话时间：今天只显示时分，今年显示月日，跨年带年份。 */
export function formatMessageTime(input?: string | null): string {
  if (!input) return "";
  const date = new Date(input);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const clock = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return clock;
  const day = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  if (date.getFullYear() === now.getFullYear()) return `${day} ${clock}`;
  return `${date.getFullYear()}-${day} ${clock}`;
}

/** 从首条消息生成会话标题（自动命名用）。 */
export function titleFromText(text: string): string {
  const plain = withoutSelectionLines(text)
    .split("\n\nAttached documents:")[0]
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return "";
  const chars = Array.from(plain);
  return chars.length > 24 ? `${chars.slice(0, 24).join("")}…` : plain;
}
