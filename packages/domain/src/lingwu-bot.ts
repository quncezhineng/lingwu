import { z } from "zod";

/**
 * 灵悟形象（BOT look）：形状 / 颜色 / 星芒 / 眼睛，另带可选展示名。
 *
 * 这里是跨端唯一的数据契约。移动端 `lingwu-bot-model.ts` 的 `LINGWU_SHAPE_META`
 * 必须与 `LINGWU_BOT_SHAPES` 保持同步（新增形状要两边一起加），服务端的智能体
 * （agent-space）与频道（channel）两个 schema 都复用它，避免各写一份枚举后走偏。
 */

/** 15 个合法形状 id，顺序与设计包 `shapes.json` 一致。 */
export const LINGWU_BOT_SHAPES = [
  "droplet",
  "page",
  "peak",
  "orbit",
  "shield",
  "cloud",
  "circle",
  "squircle",
  "capsule",
  "bead",
  "seal",
  "gem",
  "leaf",
  "blob",
  "arch",
] as const;

/**
 * 形象对象的严格校验：未知字段直接报错而不是被静默丢弃——客户端多带了键就应当被拦
 * 下来，而不是让「存进去的」和「以为的」不一致。
 */
export const lingwuBotSchema = z
  .object({
    // 形状用 refine 校验成员资格：类型上仍是 `string`（与移动端 `LingwuBotConfig.shape`
    // 对齐，避免两端同一份数据在类型上互相不兼容），运行时仍拒绝未知形状。
    shape: z
      .string()
      .trim()
      .min(1)
      .max(24)
      .refine((value) => (LINGWU_BOT_SHAPES as readonly string[]).includes(value), {
        message: "Unknown shape",
      }),
    color: z
      .string()
      .trim()
      .regex(/^#[0-9a-fA-F]{6}$/),
    accessory: z.enum(["none", "spark"]),
    eyeStyle: z.enum(["standard", "round", "calm"]),
    // 展示名：只用于无障碍与预览，不影响识别。
    name: z.string().trim().max(20).optional(),
  })
  .strict();

export type LingwuBotConfig = z.infer<typeof lingwuBotSchema>;
