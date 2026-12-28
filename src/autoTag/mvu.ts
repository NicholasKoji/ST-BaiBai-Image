import type { STContext } from '@/st/context';
import { ageOf, type CharTagField } from '@/state/charTags';

/** Read exactly this message's active swipe. Never fall back to chat/global/latest state. */
export function readMvuSnapshot(context: STContext, floor: number): Record<string, unknown> | null {
  const message = context.chat[floor];
  if (!message) return null;
  const globals = globalThis as unknown as {
    Mvu?: { getMvuData?: (options: { type: 'message'; message_id: number }) => unknown };
    TavernHelper?: { getVariables?: (options: { type: 'message'; message_id: number }) => unknown };
  };
  const sources: Array<() => unknown> = [
    () => message.variables?.[message.swipe_id ?? 0],
    () => globals.Mvu?.getMvuData?.({ type: 'message', message_id: floor }),
    () => globals.TavernHelper?.getVariables?.({ type: 'message', message_id: floor }),
  ];
  for (const read of sources) {
    try {
      const raw = read() as { stat_data?: unknown } | undefined;
      if (raw?.stat_data && typeof raw.stat_data === 'object' && !Array.isArray(raw.stat_data)) {
        return raw.stat_data as Record<string, unknown>;
      }
    } catch {
      /* An absent/initializing helper is not a reason to read an unrelated snapshot. */
    }
  }
  return null;
}

export function latestMvuFloor(context: STContext): number {
  for (let i = context.chat.length - 1; i >= 0; i--) if (readMvuSnapshot(context, i)) return i;
  return -1;
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Cancelled', 'AbortError'));
      return;
    }
    const abort = () => {
      clearTimeout(timer);
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

type Row = Record<string, unknown>;
export type FieldValues = Partial<Record<CharTagField, string>>;
export interface Portrait {
  name: string;
  aliases: string[];
  fields: FieldValues;
  outfit: Record<string, string>;
  state?: string;
}

function row(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {};
}

function text(value: unknown): string {
  if (Array.isArray(value)) value = value[0]; // 兼容 [值, 说明]
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const s = String(value)
    .replace(/[<>\r\n]/g, ' ')
    .trim()
    .slice(0, 180);
  return /^(?:-1|未知|不详|不适用|未设定|null|unknown)$/i.test(s) ? '' : s;
}
const visual: Partial<Record<CharTagField, string[]>> = {
  sex: ['性别', 'gender'],
  age: ['年龄', '实际年龄'],
  apparentAge: ['外观年龄', '外表年龄'],
  height: ['身高'],
  weight: ['体重'],
  face: ['脸型', '脸形'],
  features: ['面容气质', '面容', '长相', '五官', '面部特征'],
  eyes: ['瞳色', '眼睛', '眼色'],
  eyeShape: ['眼型'],
  brows: ['眉形'],
  nose: ['鼻型'],
  lips: ['嘴唇'],
  hair: ['发色', '头发'],
  hairStyle: ['发型', '发长'],
  bangs: ['刘海'],
  beard: ['胡须'],
  skin: ['肤色'],
  texture: ['肤质'],
  body: ['体型', '身材'],
  extra: ['身体特征', '标志特征', '外貌特征'],
  frame: ['骨架'],
  shoulders: ['肩背', '肩宽'],
  muscle: ['肌肉'],
  proportions: ['身材比例'],
  measurements: ['围度', '三围'],
  posture: ['体态'],
  demeanor: ['气质'],
  expression: ['惯常神态'],
};
const clothes = [
  '上装',
  '上衣',
  '下装',
  '裤子',
  '裙子',
  '内衣',
  '袜子',
  '鞋子',
  '鞋',
  '配饰',
  '饰品',
  '外套',
  'top',
  'bottom',
  'shoes',
  'accessories',
  'socks',
  'underwear',
];
function grab(data: Row, names: string[]) {
  for (const key of names) {
    const value = text(data[key]);
    if (value) return value;
  }
  return '';
}
export function splitAliases(value = '') {
  return value
    .split(/[,，、/|;；()（）]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** 只接受人物容器中明确列出的可视字段，不遍历或转发整个 stat_data。 */
export function portraitsFrom(data: Row | null, withOutfit = true, withState = false): Portrait[] {
  if (!data) return [];
  const result: Portrait[] = [];
  function take(raw: unknown, key = '') {
    const p = row(raw);
    if (p.启用 === false || p.enabled === false || !Object.keys(p).length) return;
    const base = { ...p, ...row(p.基础信息 ?? p.基本信息 ?? p.基础资料 ?? p.basic ?? p.profile) };
    const name = grab(base, ['姓名', '名字', '名称', 'name']) || (/^\d+$/.test(key) ? '' : text(key));
    if (!name) return;
    const looks = { ...base, ...row(p.外貌 ?? p.外观 ?? p.appearance ?? p.相貌) };
    const fields: FieldValues = {};
    for (const [field, labels] of Object.entries(visual)) {
      let val = grab(looks, [...labels, field]);
      if (field === 'age') val = ageOf(val);
      if (val) fields[field as CharTagField] = val;
    }
    if (!fields.features) {
      const value = grab(p, ['外貌', '外观', 'appearance']);
      if (value) fields.features = value;
    }
    const outfit: Record<string, string> = {};
    if (withOutfit) {
      const wear = p.穿着 ?? p.衣着 ?? p.服装 ?? p.outfit ?? p.clothing;
      if (text(wear)) outfit.穿着 = text(wear);
      for (const label of clothes) {
        const value = text(row(wear)[label]);
        if (value) outfit[label] = value;
      }
    }
    if (!Object.keys(fields).length && !Object.keys(outfit).length) return;
    const aliases = [
      ...new Set([text(key), ...splitAliases(name), ...splitAliases(grab(base, ['别名', '昵称', 'alias']))]),
    ].filter((x) => x && x !== name && !/^\d+$/.test(x));
    result.push({
      name,
      aliases,
      fields,
      outfit,
      ...(withState ? { state: grab(p, ['当前状态', 'state']) } : {}),
    });
  }
  for (const key of ['主角', '玩家', '主人公', 'player', 'protagonist', 'user']) take(data[key]);
  for (const key of [
    'NPC序列',
    'NPC列表',
    'NPC',
    '角色列表',
    '人物列表',
    '人物',
    '角色',
    '角色档案',
    '角色信息',
    'characters',
    'npcs',
  ]) {
    const group = data[key];
    if (group && typeof group === 'object') {
      for (const [name, value] of Object.entries(group)) take(value, name);
    }
  }
  return result;
}

/** 同名或别名冲突宁可不补，避免把另一个人的年龄贴过来。 */
export function uniqueMatch<T extends { name: string }>(
  people: T[],
  name: string,
  aliases: (p: T) => string[],
): T | undefined {
  const exact = people.filter((p) => p.name === name);
  if (exact.length) return exact.length === 1 ? exact[0] : undefined;
  const matches = people.filter((p) => aliases(p).includes(name));
  return matches.length === 1 ? matches[0] : undefined;
}

export async function waitForSnapshot(
  ctx: STContext,
  floor: number,
  signal: AbortSignal,
  previous?: unknown,
  timeout = 8000,
): Promise<Row | null> {
  const target = ctx.chat[floor],
    swipe = target?.swipe_id,
    chat = ctx.getCurrentChatId();
  const end = Date.now() + timeout;
  for (;;) {
    if (
      signal.aborted ||
      ctx.getCurrentChatId() !== chat ||
      ctx.chat[floor] !== target ||
      target?.swipe_id !== swipe
    )
      throw new DOMException('Cancelled', 'AbortError');
    const data = readMvuSnapshot(ctx, floor);
    if (data && data !== previous && Object.keys(data).length) return data;
    if (Date.now() >= end) return null;
    await pause(Math.min(150, end - Date.now()), signal);
  }
}
