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
  details?: { field: string; value: string }[];
  /** 按部位存放固定外观，不与当前状态或通用人物 tag 混用。 */
  parts?: { part: string; value: string; tag?: string }[];
  tags?: FieldValues;
}

function row(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {};
}

function text(value: unknown): string {
  if (Array.isArray(value)) value = value[0]; // 兼容 [值, 说明]
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') return '';
  const s = String(value)
    .replace(/[<>\r\n]/g, ' ')
    .trim();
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

// 路径相对单个人物，用 JSON 数组作键，避免同名叶子、点号或数组下标互相覆盖。
// 聊天元数据仅保存用户改过的路径和开关，不保存变量值。
export interface MvuChoice {
  scope: string;
  path: string;
  enabled: boolean;
}
export interface MvuSelection {
  choices: MvuChoice[];
  outfit: boolean;
  state: boolean;
}
export interface MvuItem {
  key: string;
  path: string[];
  value: string;
  enabled: boolean;
  kind: 'name' | 'alias' | 'appearance' | 'wear' | 'state' | 'detail' | 'part';
  field?: CharTagField;
}
export interface MvuProfile {
  id: string;
  npc: boolean;
  name: string;
  containerName: string;
  items: MvuItem[];
}
export const NPC_SCOPE = 'npc';
const basicKeys = ['基础信息', '基本信息', '基础资料', 'basic', 'profile'];
const appearanceKeys = ['外貌', '外观', 'appearance', '相貌'];
const wearKeys = ['穿着', '衣着', '服装', 'outfit', 'clothing'];
const nameKeys = ['姓名', '名字', '名称', 'name'];
const aliasKeys = ['别名', '昵称', 'alias'];
const visualKeys = new Map<string, CharTagField>();
for (const [field, labels] of Object.entries(visual)) {
  for (const key of [...labels, field]) visualKeys.set(key, field as CharTagField);
}

// 只决定初始勾选和已知绘图字段的映射。未识别的键仍可在 UI 单独选中。
// 旧式 [值, 说明] 只默认读取第一项，说明和普通数组的其他项仍各自可选。
function classify(path: string[], cfg: MvuSelection): Pick<MvuItem, 'kind' | 'field' | 'enabled'> {
  const keys = path.at(-1) === '0' ? path.slice(0, -1) : path;
  const [top] = keys;
  const key = keys.at(-1)!;
  const direct = keys.length === 1;
  const basic = direct || (keys.length === 2 && basicKeys.includes(top));
  if (top === '私密状态' && keys.length === 3 && key === '外观描述')
    return { kind: 'part', enabled: false };
  if (appearanceKeys.includes(top) && keys.length === 2 && key === '罩杯')
    return { kind: 'appearance', field: 'measurements', enabled: false };
  if (basic && nameKeys.includes(key)) return { kind: 'name', enabled: true };
  if (basic && aliasKeys.includes(key)) return { kind: 'alias', enabled: true };
  if (basic || (keys.length === 2 && appearanceKeys.includes(top))) {
    const field = visualKeys.get(key) ?? (direct && appearanceKeys.includes(key) ? 'features' : undefined);
    if (field) return { kind: 'appearance', field, enabled: true };
  }
  if (wearKeys.includes(top) && (direct || (keys.length === 2 && clothes.includes(key))))
    return { kind: 'wear', enabled: cfg.outfit };
  if (direct && ['当前状态', 'state'].includes(key)) return { kind: 'state', enabled: cfg.state };
  return { kind: 'detail', enabled: false };
}

/** 在「全部 NPC」中改动一个路径时，只同步该路径，保留其他个人选择。 */
export function changeMvuChoices(
  choices: MvuChoice[],
  scope: string,
  paths: string[],
  enabled: boolean | null,
): MvuChoice[] {
  const keys = new Set(paths);
  const next = choices.filter((r) => {
    if (r.scope !== scope && !(scope === NPC_SCOPE && r.scope.startsWith('npc:'))) return true;
    return enabled !== null && !keys.has(r.path);
  });
  if (enabled !== null) for (const path of keys) next.push({ scope, path, enabled });
  return next;
}

/** 面板与实际写词共用同一份解析逻辑。只进入角色容器，绝不遍历整个 stat_data。 */
export function mvuProfiles(
  data: Row | null,
  cfg: MvuSelection = { choices: [], outfit: true, state: false },
): MvuProfile[] {
  if (!data) return [];
  const rules = new Map<string, Map<string, boolean>>();
  for (const rule of cfg.choices) {
    if (!rules.has(rule.scope)) rules.set(rule.scope, new Map());
    rules.get(rule.scope)!.set(rule.path, rule.enabled);
  }
  const profiles: MvuProfile[] = [];
  function take(raw: unknown, root: string, key?: string) {
    const p = row(raw);
    if (!Object.keys(p).length) return;
    const npc = key !== undefined;
    const containerName = key && !/^\d+$/.test(key) ? text(key) : '';
    const name =
      basicKeys.map((k) => grab(row(p[k]), nameKeys)).find(Boolean) || grab(p, nameKeys) || containerName;
    if (!name) return;
    const id = npc ? 'npc:' + JSON.stringify([root, containerName || name]) : 'player:' + root;
    const personal = rules.get(id);
    const common = npc ? rules.get(NPC_SCOPE) : undefined;
    const inactive = p.启用 === false || p.enabled === false;
    const items: MvuItem[] = [];
    function visit(value: unknown, path: string[]) {
      if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) visit(v, [...path, k]);
        return;
      }
      const key = JSON.stringify(path);
      const descriptor = classify(path, cfg);
      const enabled = personal?.get(key) ?? common?.get(key) ?? (!inactive && descriptor.enabled);
      items.push({ ...descriptor, key, path, value: value == null ? '' : String(value), enabled });
    }
    visit(p, []);
    if (items.length) profiles.push({ id, npc, name, containerName, items });
  }
  for (const root of ['主角', '玩家', '主人公', 'player', 'protagonist', 'user']) take(data[root], root);
  for (const root of [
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
    const group = data[root];
    if (group && typeof group === 'object') {
      for (const [key, value] of Object.entries(group)) take(value, root, key);
    }
  }
  return profiles;
}

/** 只构造已选字段的快照，原始人物对象和面板条目都不交给写词模型。 */
export function selectedPortraits(profiles: MvuProfile[]): Portrait[] {
  const people: Portrait[] = [];
  for (const p of profiles) {
    const items = p.items.filter((x) => x.enabled && text(x.value));
    if (!items.length) continue;
    const name = text(items.find((i) => i.kind === 'name')?.value) || p.containerName || p.name;
    const aliases = new Set([p.containerName, ...splitAliases(name)]);
    const person: Portrait = { name, aliases: [], fields: {}, outfit: {} };
    for (const item of items) {
      const value = text(item.value);
      const key = item.path.at(-1) === '0' ? item.path.at(-2)! : item.path.at(-1)!;
      if (item.kind === 'name') {
        if (value !== name) aliases.add(value);
      } else if (item.kind === 'alias') {
        for (const alias of splitAliases(value)) aliases.add(alias);
      } else if (item.kind === 'part') {
        (person.parts ??= []).push({ part: item.path[1], value });
      } else if (item.field && !person.fields[item.field]) {
        const val = item.field === 'age' ? ageOf(value) : key === '罩杯' ? '罩杯 ' + value : value;
        if (val) person.fields[item.field] = val;
      } else if (item.kind === 'wear' && !person.outfit[key]) {
        person.outfit[key] = value;
      } else if (item.kind === 'state' && !person.state) {
        person.state = value;
      } else {
        (person.details ??= []).push({ field: item.path.join(' / '), value });
      }
    }
    person.aliases = [...aliases].filter((x) => x && x !== name && !/^\d+$/.test(x));
    people.push(person);
  }
  return people;
}

export function portraitsFrom(data: Row | null, cfg?: MvuSelection): Portrait[] {
  return selectedPortraits(mvuProfiles(data, cfg));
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
