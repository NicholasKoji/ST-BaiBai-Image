import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  latestMvuFloor,
  readMvuSnapshot,
  waitForSnapshot,
  portraitsFrom,
  mvuProfiles,
  NPC_SCOPE,
  changeMvuChoices,
  selectedPortraits,
} from './mvu';
import { readPortraitSettings } from '@/state/portraitSettings';
import { composePortrait, portraitReference } from './portraits';
import type { STContext } from '@/st/context';

const fixture = () => ({
  角色: {
    苏晴雅: {
      外貌: { 头发: '棕色中长发', 面容: '柔和鹅蛋脸' },
      穿着: { 上装: '蓝色衬衫', 下装: '深色长裤' },
      想法: 'DO_NOT_SEND',
    },
  },
  金钱: 999,
  falseValue: false,
  zero: 0,
  empty: '',
});
const context = (): STContext =>
  ({
    chat: [{ mes: '苏晴雅走进房间。', name: 'Narrator', is_user: false, is_system: false, swipe_id: 0 }],
    getCurrentChatId: () => 'a',
  }) as STContext;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('per-chat MVU field selection', () => {
  const data = {
    主角: { 基础信息: { 姓名: '春', 年龄: 24, 身份: 'PLAYER' } },
    NPC序列: {
      夏: {
        基础信息: { 年龄: 32, 身份: 'DESIGNER', 好感度: 0 },
        外貌: { 身高: '171cm' },
        穿着: { 上装: 'BLUE', 配饰: 'GREEN' },
        性格: { 主色调: 'CALM' },
        当前状态: 'WALKING',
        当前想法: 'HIDDEN',
        自定义: { '甲.乙': { 当前状态: 'CUSTOM' }, 甲: { 乙: { 当前状态: 'OTHER' } }, 空: '' },
        记录: [{ 有效: false }, { 有效: true }],
      },
      秋: { 基础信息: { 年龄: 25, 身份: 'TEACHER' }, 穿着: { 上装: 'RED' } },
      冬: { 性格: { 主色调: 'SHY' } },
    },
    当前场景: { 天气: 'NEVER' },
  };
  const config = { ...readPortraitSettings(null), mode: 'mvu' as const };
  const ctx = (choices: typeof config.choices) => ({
    people: portraitsFrom(data, { ...config, choices }),
    config: { ...config, choices },
    locked: new Set<string>(),
  });
  const [, summer] = mvuProfiles(data);
  const age = JSON.stringify(['基础信息', '年龄']);
  const job = JSON.stringify(['基础信息', '身份']);
  it('shows every nested leaf in the panel, including unrecognized and empty values, without auto-sending them', () => {
    expect(mvuProfiles(data).map((x) => x.name)).toEqual(['春', '夏', '秋', '冬']);
    expect(summer.items.map((x) => x.path)).toContainEqual(['自定义', '空']);
    expect(summer.items.map((x) => x.path)).toContainEqual(['记录', '1', '有效']);
    expect(summer.items).toHaveLength(14);
    expect(portraitReference(ctx([]))).not.toMatch(
      /DESIGNER|PLAYER|CALM|HIDDEN|SHY|CUSTOM|OTHER|WALKING|NEVER/,
    );
    expect(ctx([]).people[1].outfit).toEqual({ 上装: 'BLUE', 配饰: 'GREEN' });
  });
  it('respects common choices and individual exceptions all the way to the writer and age injection', () => {
    const common = changeMvuChoices([], NPC_SCOPE, [job], true);
    const personal = changeMvuChoices(common, summer.id, [age, JSON.stringify(['穿着', '上装'])], false);
    const sent = portraitReference(ctx(personal));
    expect(sent).toContain('DESIGNER');
    expect(sent).toContain('TEACHER');
    expect(sent).toContain('GREEN');
    expect(sent).toContain('RED');
    expect(sent).not.toMatch(/BLUE|PLAYER|HIDDEN|32/);
    const tags = (name: string) => composePortrait({ name, tag: 'smile', nl: '' }, [], ctx(personal)).tag;
    expect(tags('夏')).toBe('171cm, smile');
    expect(tags('秋')).toContain('25 years old');
    expect(tags('春')).toContain('24 years old');
    const synced = changeMvuChoices(personal, NPC_SCOPE, [age], true);
    expect(ctx(synced).people[1].fields.age).toBe('32');
    expect(ctx(synced).people[1].outfit).toEqual({ 配饰: 'GREEN' });
    expect(changeMvuChoices(personal, summer.id, [], null)).toEqual(common);
    expect(changeMvuChoices(personal, NPC_SCOPE, [], null)).toEqual([]);
  });
  it('persists only paths, reads fresh values, and preserves zero, false and distinct nested paths', () => {
    const choices = changeMvuChoices(
      [],
      summer.id,
      [
        ['自定义', '甲.乙', '当前状态'],
        ['基础信息', '好感度'],
        ['记录', '0', '有效'],
        ['性格', '主色调'],
      ].map((x) => JSON.stringify(x)),
      true,
    );
    const settings = readPortraitSettings({
      chatMetadata: {
        baibai_image_portraits: {
          mode: 'manual',
          follow: true,
          choices: [...choices, null, { enabled: 'yes' }],
          outfit: false,
          state: true,
        },
      },
    } as unknown as STContext);
    expect(settings.choices).toEqual(choices);
    expect(JSON.stringify(settings)).not.toContain('CALM');
    const next = structuredClone(data);
    next.NPC序列.夏.性格.主色调 = 'BRIGHT';
    const people = selectedPortraits(mvuProfiles(next, settings));
    const sent = JSON.stringify(people);
    expect(sent).not.toMatch(/BLUE|GREEN|OTHER|HIDDEN|NEVER|CALM/);
    expect(sent).toContain('BRIGHT');
    expect(sent).toContain('CUSTOM');
    expect(sent).toContain('WALKING');
    expect(people[1].details?.map((d) => d.value)).toContain('0');
    expect(people[1].details?.map((d) => d.value)).toContain('false');
  });
  it('can clear one NPC or opt in to only a custom field, with stable identity for arrays', () => {
    const none = changeMvuChoices(
      [],
      summer.id,
      summer.items.map((i) => i.key),
      false,
    );
    expect(ctx(none).people.some((p) => p.name === '夏')).toBe(false);
    const only = changeMvuChoices(none, summer.id, [job], true);
    expect(ctx(only).people[1]).toEqual({
      name: '夏',
      aliases: [],
      outfit: {},
      fields: {},
      details: [{ field: '基础信息 / 身份', value: 'DESIGNER' }],
    });
    const npcs = [
      { name: 'A', age: [24, 'COMMENT'] },
      { name: 'B', age: 48 },
    ];
    const [a] = mvuProfiles({ npcs });
    const choices = changeMvuChoices([], a.id, [JSON.stringify(['age', '0'])], false);
    const people = portraitsFrom({ npcs: [...npcs].reverse() }, { ...config, choices });
    expect(people.map((p) => p.fields.age)).toEqual(['48', undefined]);
    expect(JSON.stringify(people)).not.toContain('COMMENT');
  });
});

describe('target-bound MVU snapshots', () => {
  it('reads the requested message and active swipe, not the latest or previous swipe', () => {
    const ctx = context();
    ctx.chat[0].variables = [{ stat_data: { outfit: 'old' } }, { stat_data: { outfit: 'new' } }];
    ctx.chat[0].swipe_id = 1;
    ctx.chat.push({ ...ctx.chat[0], variables: [{ stat_data: { outfit: 'future' } }], swipe_id: 0 });
    expect(readMvuSnapshot(ctx, 0)).toEqual({ outfit: 'new' });
  });
  it('supports the MVU read API and always passes a concrete target id', () => {
    const getMvuData = vi.fn(() => ({ stat_data: { outfit: 'blue' }, schema: 'not sent' }));
    vi.stubGlobal('Mvu', { getMvuData });
    expect(readMvuSnapshot(context(), 0)).toEqual({ outfit: 'blue' });
    expect(getMvuData).toHaveBeenCalledWith({ type: 'message', message_id: 0 });
  });
  it('supports TavernHelper read API and tolerates unavailable helper exceptions', () => {
    vi.stubGlobal('Mvu', {
      getMvuData() {
        throw Error('initializing');
      },
    });
    vi.stubGlobal('TavernHelper', { getVariables: () => ({ stat_data: { outfit: 'blue' } }) });
    expect(readMvuSnapshot(context(), 0)).toEqual({ outfit: 'blue' });
  });
  it('does not use the UI preview floor for generation', async () => {
    const ctx = context();
    ctx.chat[0].variables = [{ stat_data: fixture() }];
    ctx.chat.push({ ...ctx.chat[0], variables: [] });
    expect(latestMvuFloor(ctx)).toBe(0);
    expect(await waitForSnapshot(ctx, 1, new AbortController().signal, undefined, 0)).toBeNull();
  });
  it('waits for a new snapshot and cancels when the swipe changes', async () => {
    vi.useFakeTimers();
    const ctx = context(),
      old = fixture(),
      fresh = { player: { name: 'Liu', age: 40 } };
    ctx.chat[0].variables = [{ stat_data: old }];
    const request = waitForSnapshot(ctx, 0, new AbortController().signal, old);
    ctx.chat[0].variables = [{ stat_data: fresh }];
    await vi.advanceTimersByTimeAsync(150);
    expect(await request).toEqual(fresh);
    const pending = waitForSnapshot(ctx, 0, new AbortController().signal, fresh);
    const check = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    ctx.chat[0].swipe_id = 1;
    await vi.advanceTimersByTimeAsync(150);
    await check;
  });
  it('uses a visual allowlist and does not mutate the message', () => {
    const data = fixture();
    const [p] = portraitsFrom(data);
    expect(p.name).toBe('苏晴雅');
    expect(p.fields.features).toBe('柔和鹅蛋脸');
    expect(p.outfit.上装).toBe('蓝色衬衫');
    expect(JSON.stringify(p)).not.toContain('DO_NOT_SEND');
    expect(portraitsFrom(data, { outfit: false, state: false, choices: [] })[0].outfit).toEqual({});
    p.fields.hair = 'changed';
    expect(data).toEqual(fixture());
  });
});
