/**
 * Lingwu BOT 形象文案（命名空间 `bot`）。
 *
 * 四组 key：
 * - `bot.*`        状态、眼睛风格、配件，以及形象选择器界面文案；
 * - `botShape.*`   15 个形状的名字（对应设计包 shapes.json 的 `name`）；
 * - `botShapeHint.*` 15 个形状的用途提示（对应 shapes.json 的 `hint`）；
 * - `botColor.*`   6 色调色板的名字（对应 shapes.json 的 `palette`）。
 */
const bot = {
  // —— 状态（形状不变，只有眼睛与动效变化） ——
  "bot.stateIdle": "Idle",
  "bot.stateThinking": "Thinking",
  "bot.stateAlert": "Alert",
  "bot.stateDone": "Done",
  "bot.stateSleep": "Sleeping",

  // —— 眼睛风格 ——
  "bot.eyeStandard": "Standard",
  "bot.eyeRound": "Round",
  "bot.eyeCalm": "Calm",

  // —— 星芒配件 ——
  "bot.accessorySpark": "Spark",
  "bot.accessoryNone": "None",

  // —— 形象选择器 ——
  "bot.pickerTitle": "Agent look",
  "bot.pickerSubtitle": "Shape and color identify the agent; eyes and motion show its state.",
  "bot.pickerColor": "Color",
  "bot.pickerCustom": "Custom",
  "bot.pickerCustomPanel": "Saturation and brightness",
  "bot.pickerCustomHue": "Hue",
  "bot.pickerCustomHex": "Hex",
  "bot.pickerShape": "Shape",
  "bot.pickerAccessory": "Spark",
  "bot.pickerEyes": "Eyes",
  "bot.pickerPreviewSize": "Sizes",
  "bot.pickerPreviewState": "States",
  "bot.pickerRandom": "Surprise me",
  "bot.pickerDone": "Done",
  "bot.pickerContrast": "This color is light, so the eyes switch to ink for contrast.",
  "bot.pickerChange": "Change look",

  // —— 15 个形状的名字 ——
  "botShape.droplet": "Glow Drop",
  "botShape.page": "Page Sheet",
  "botShape.peak": "Twin Peak",
  "botShape.orbit": "Star Ring",
  "botShape.shield": "Hex Shield",
  "botShape.cloud": "Cloud Puff",
  "botShape.circle": "Disc",
  "botShape.squircle": "Squircle",
  "botShape.capsule": "Capsule",
  "botShape.bead": "Abacus Bead",
  "botShape.seal": "Seal",
  "botShape.gem": "Gem",
  "botShape.leaf": "Leaf",
  "botShape.blob": "Blob",
  "botShape.arch": "Arch",

  // —— 15 个形状的用途提示 ——
  "botShapeHint.droplet": "Insight · Lead",
  "botShapeHint.page": "Filings · Docs",
  "botShapeHint.peak": "Markets · Trends",
  "botShapeHint.orbit": "Macro · Overview",
  "botShapeHint.shield": "Risk · Guard",
  "botShapeHint.cloud": "Memory · Review",
  "botShapeHint.circle": "General · Steady",
  "botShapeHint.squircle": "General · Order",
  "botShapeHint.capsule": "General · Brisk",
  "botShapeHint.bead": "Compute · Verify",
  "botShapeHint.seal": "Delivery · Signed off",
  "botShapeHint.gem": "Value · Select",
  "botShapeHint.leaf": "Growth · Emerging",
  "botShapeHint.blob": "General · Friendly",
  "botShapeHint.arch": "Research · Institutional",

  // —— 6 色调色板 ——
  "botColor.brand": "Brand blue",
  "botColor.teal": "Ink teal",
  "botColor.amber": "Amber",
  "botColor.vermilion": "Vermilion",
  "botColor.mist": "Mist blue",
  "botColor.mint": "Mint",
};

export default bot;
