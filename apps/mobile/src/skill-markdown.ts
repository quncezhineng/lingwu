/**
 * 移动端 SKILL.md 解析入口。
 *
 * 实现已抽到 `packages/domain/src/skill-markdown.ts`，与服务端解压技能包（T24）共用同一份
 * 逻辑；这里只做转发，保持既有 `import ... from "./skill-markdown"` 路径不变。
 */
export {
  type ParsedSkill,
  type ParseSkillOptions,
  parseSkillMarkdown,
  SkillMarkdownError,
  skillNameFromFile,
} from "../../../packages/domain/src/skill-markdown";
