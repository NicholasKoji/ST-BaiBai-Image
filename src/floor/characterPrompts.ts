import { uniqueMatch } from '@/autoTag/mvu';
import { aliasesOf, alignPortraits, composePortrait, maturitySentence, translated } from '@/autoTag/portraits';
import type { ImageCharacterPrompt } from '@/autoTag/protocol';
import { getContext } from '@/st/context';
import {
  charTagsBeforeFloor,
  lockedCharTagNames,
  profileGaps,
  readCharTagFloorDelta,
  type CharTagAutoOp,
  type CharTagEntry,
} from '@/state/charTags';
import { readPortraitSettings, type PortraitSettings } from '@/state/portraitSettings';

// 同楼的 set（如剧情中途染发）只存了顺序，没有图片位置。用镜头原有的档案词
// 认出变化前的值，避免把楼尾的外貌倒灌到更早的镜头。整份 profile 仍对全楼生效。
function atScene(entry: CharTagEntry, ops: CharTagAutoOp[], tags: Set<string>): CharTagEntry {
  const fields = { ...entry.fields };
  for (const op of ops) {
    if (op.name !== entry.name || op.kind !== 'set' || op.field === 'raw' || op.field === 'nl') continue;
    const field = op.field;
    const matches = (value: string) => {
      const parts = translated(field, value).split(',').map(v => v.trim()).filter(Boolean);
      return parts.length > 0 && parts.every(t => tags.has(t));
    };
    if (matches(fields[field])) continue;
    const change = entry.history.find(h => h.at === op.at && h.field === field && h.to === op.value);
    if (change?.from && matches(change.from)) fields[field] = change.from;
  }
  return { ...entry, fields };
}

/** 一个槽位只刷新已有的人物栏。找不到唯一完整档案时保留原人物词，防止丢失旧译词。 */
export function refreshCharacters(
  cast: ImageCharacterPrompt[],
  entries: CharTagEntry[],
  config: PortraitSettings,
  locked: ReadonlySet<string>,
  ops: CharTagAutoOp[] = [],
): ImageCharacterPrompt[] {
  const next = cast.map(c => {
    const entry = uniqueMatch(entries, c.name, aliasesOf);
    if (!entry || profileGaps(entry.fields).length) return c;
    const tags = c.tag.split(',').map(t => t.trim());
    const trace = c.trace?.length === tags.length && /^[pmftaud]+$/.test(c.trace) ? c.trace : '';
    // f/m/t/p 是旧档案、MVU 及旧锁定值。只重建这部分和年龄校准 d。
    // 旧版无来源标记时保留原词，交给 composePortrait 去重并统一年龄和身高。
    const scene = tags.filter((_, i) => !trace || trace[i] === 'a' || trace[i] === 'u');
    const fixed = new Set(tags.filter((_, i) => trace && 'fmpt'.includes(trace[i])));
    const nl = trace.includes('d') && c.nl.endsWith(maturitySentence)
      ? c.nl.slice(0, -maturitySentence.length) : c.nl;
    const subject = atScene(entry, ops, fixed);
    const result = composePortrait(
      { name: entry.name, tag: scene.join(', '), nl },
      [subject],
      { config, locked, people: [] },
    );
    // 手填词在预览中仍标为手填，不把它误报成写词模型输出。
    const manual = new Set(tags.filter((_, i) => !trace || trace[i] === 'u'));
    if (manual.size && result.trace) {
      const parts = result.tag.split(',').map(v => v.trim());
      result.trace = [...result.trace].map((s, i) => s === 'a' && manual.has(parts[i]) ? 'u' : s).join('');
    }
    return { ...result, name: c.name };
  });
  if (next.every((c, i) => c === cast[i])) return cast;
  const aligned = alignPortraits(next);
  // 对比年龄需要全体在场人物，但不能顺手改写未匹配的角色。
  return aligned.map((c, i) => next[i] === cast[i] ? cast[i] : c);
}

/** 预览与实际出图共用。每次发起任务时读取当前回复，绝不读取之后楼层的档案。 */
export function floorCharacters(
  cast: ImageCharacterPrompt[], chatId: string, floor: number, swipeId: number,
): ImageCharacterPrompt[] {
  const ctx = getContext();
  const message = ctx?.chat[floor];
  if (!cast.length || !ctx || !message || ctx.getCurrentChatId() !== chatId ||
      (message.swipe_id ?? 0) !== swipeId) return cast;
  const delta = readCharTagFloorDelta(message);
  return refreshCharacters(
    cast, charTagsBeforeFloor(floor + 1), readPortraitSettings(ctx), lockedCharTagNames(),
    delta?.swipe === swipeId ? delta.ops : [],
  );
}
