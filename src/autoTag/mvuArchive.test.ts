import { afterEach, describe, expect, it, vi } from 'vitest';
import { portraitSession, readPortraitSettings, type PortraitSettings } from '@/state/portraitSettings';
import { saveArchive, syncPortraits } from '@/state/mvuSync';
import type { STContext, STMessage } from '@/st/context';
import { changeMvuChoices, mvuProfiles, portraitsFrom } from './mvu';
import { composePortrait, portraitReference } from './portraits';
import { parseImagePlan } from './protocol';
import {
  ARCHIVE_KEY,
  applyTranslations,
  attachArchive,
  buildArchive,
  finishArchive,
  previousArchive,
  translationInstruction,
  translationTasks,
} from './mvuArchive';

const data = {
  NPC序列: {
    林: {
      基础信息: { 年龄: 36, 身份: 'role only' },
      外貌: { 面容气质: '清秀', 体型: '匀称', 身高: 175, 身体特征: '浅色印记' },
      私密状态: {
        甲: { 外观描述: '浅色斑点', 当前状态: 'TEMP_A' },
        乙: { 外观描述: '细线状印记', 当前状态: 'TEMP_B' },
      },
      穿着: { 上装: 'CLOTHING' },
      当前想法: 'THOUGHT',
      当前状态: 'TEMP_C',
    },
    何: { 年龄: 27, 外貌: { 体型: '高挑' }, 私密状态: { 甲: { 外观描述: 'OTHER_PERSON' } } },
  },
};
const [lin] = mvuProfiles(data);
const cfg: PortraitSettings = {
  ...readPortraitSettings(null),
  mode: 'mvu',
  choices: changeMvuChoices(
    [],
    lin.id,
    lin.items.map((i) => i.key),
    true,
  ),
};
const people = portraitsFrom(data, cfg);
const make = () => buildArchive(people, cfg, new Set(), 0);
const msg = (): STMessage => ({
  mes: 'unchanged',
  name: 'assistant',
  is_user: false,
  is_system: false,
  swipe_id: 0,
  variables: [{ stat_data: structuredClone(data) }],
  extra: { old: 'keep' },
});
function context() {
  const chat = [msg()];
  const ctx = {
    chatMetadata: { baibai_image_portraits: structuredClone(cfg) },
    chat,
    getCurrentChatId: () => 'chat',
    saveChat: vi.fn(async () => {}),
    generateRaw: vi.fn(async () => '{"mvuTags":{"v0":"refined features"}}'),
  };
  portraitSession.chatId = 'chat';
  vi.stubGlobal('window', { SillyTavern: { getContext: () => ctx } });
  vi.stubGlobal('toastr', {
    warn: vi.fn(),
    warning: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  });
  return ctx;
}
afterEach(() => {
  vi.unstubAllGlobals();
  portraitSession.chatId = '';
});

describe('MVU long-term appearance', () => {
  it('persists each selected appearance independently, never the state or clothing', () => {
    const archive = make();
    expect(archive.people[0].fields).toMatchObject({
      age: '36',
      height: '175',
      body: '匀称',
      features: '清秀',
      extra: '浅色印记',
    });
    expect(archive.people[0].parts).toEqual([
      { part: '甲', value: '浅色斑点' },
      { part: '乙', value: '细线状印记' },
    ]);
    expect(JSON.stringify(archive)).not.toMatch(/TEMP_|THOUGHT|OTHER_PERSON|CLOTHING|role only/);
    const sent = portraitReference({
      people: attachArchive(people, archive),
      config: cfg,
      locked: new Set(),
    });
    expect(sent).toContain('TEMP_A');
    expect(sent).toContain('浅色斑点');
    expect(sent).not.toContain('OTHER_PERSON');
    expect(portraitsFrom(data)[0].parts).toBeUndefined();
  });
  it('syncs on an empty changes list; routes translations by id and keeps parts out of generic tags', () => {
    const archive = make();
    const list = attachArchive(people, archive);
    const tasks = translationTasks(archive);
    const id = tasks.find((t) => t.label === 'parts / 甲')!.id;
    const plan = parseImagePlan(
      JSON.stringify({
        images: [
          {
            position: 'P1',
            tag: 'group',
            characters: [{ name: '林', tag: 'smile', visual: { features: 'refined features' } }],
          },
        ],
        changes: [],
        mvuTags: { [id]: 'faint spots', garbage: 'unrequested' },
      }),
      [{ id: 'P1', sourceLine: 0, text: 'scene' }],
      0,
      1,
    );
    finishArchive(archive, tasks, plan);
    expect(list[0].parts?.[0].tag).toBe('faint spots');
    expect(list[0].parts?.[1].tag).toBeUndefined();
    expect(list[0].tags?.features).toBe('refined features');
    const result = composePortrait(plan.images[0].characters[0], [], {
      people: list,
      locked: new Set(),
      config: cfg,
    });
    expect(result.tag).toContain('refined features');
    expect(result.tag).toContain('36 years old');
    expect(result.tag).not.toContain('faint spots');
    expect(JSON.stringify(archive)).not.toContain('unrequested');
  });
  it('reuses matching translations across state changes only, and drops unchecked paths', () => {
    const archive = make();
    archive.people[0].parts[0].tag = 'spot';
    archive.people[0].parts[1].tag = 'line';
    const next = structuredClone(data);
    next.NPC序列.林.私密状态.甲.当前状态 = 'NEW_TEMP';
    next.NPC序列.林.私密状态.乙.外观描述 = '新描述';
    const a = buildArchive(portraitsFrom(next, cfg), cfg, new Set(), 1, archive);
    expect(a.people[0].parts[0].tag).toBe('spot');
    expect(a.people[0].parts[1].tag).toBeUndefined();
    const selected = {
      ...cfg,
      choices: changeMvuChoices(cfg.choices, lin.id, [JSON.stringify(['私密状态', '甲', '外观描述'])], false),
    };
    const active = portraitsFrom(next, selected);
    const b = buildArchive(active, selected, new Set(), 1, a);
    const sent = portraitReference({ people: attachArchive(active, b), config: selected, locked: new Set() });
    expect(sent).toContain('NEW_TEMP');
    expect(sent).not.toMatch(/浅色斑点|spot/);
    expect(b.people[0].parts.map((p) => p.part)).toEqual(['乙']);
  });
  it('respects manual field pins, protected global characters, mode and active swipe', () => {
    const manual: PortraitSettings = {
      ...cfg,
      mode: 'manual',
      follow: true,
      pins: [{ name: '林', fields: { age: '42' } }],
    };
    const archive = buildArchive(people, manual, new Set(['何']), 1);
    expect(archive.people).toHaveLength(1);
    expect(archive.people[0].fields.age).toBeUndefined();
    expect(buildArchive(people, { ...cfg, mode: 'auto' }, new Set(), 0).people).toEqual([]);
    const chat = [msg(), msg()];
    chat[0].extra![ARCHIVE_KEY] = archive;
    chat[1].extra![ARCHIVE_KEY] = make();
    expect(previousArchive(chat, 0)).toBeUndefined();
    chat[0].swipe_id = 1;
    expect(previousArchive(chat, 0)).toBe(archive);
  });
  it('local sync saves only an extra record without a network model call or editing story data', async () => {
    const ctx = context();
    await syncPortraits();
    expect(ctx.saveChat).toHaveBeenCalledOnce();
    expect(ctx.generateRaw).not.toHaveBeenCalled();
    expect(ctx.chat[0].extra).toEqual({ old: 'keep', [ARCHIVE_KEY]: make() });
    expect(ctx.chat[0].mes).toBe('unchanged');
    expect(ctx.chat[0].variables?.[0]?.stat_data).toEqual(data);
  });
  it('single-person AI refresh sends only stable inputs and rejects unrelated result keys', async () => {
    const ctx = context();
    const tasks = translationTasks(make(), '林');
    const prompt = translationInstruction(tasks, true);
    expect(prompt).not.toMatch(/TEMP_|THOUGHT|CLOTHING|高挑/);
    expect(prompt).toContain('细线状印记');
    expect(applyTranslations(tasks, { unknown: 'ok', v0: '<tag>' })).toBe(0);
    await syncPortraits('林');
    expect(ctx.generateRaw).toHaveBeenCalledOnce();
    expect(ctx.saveChat).toHaveBeenCalledOnce();
    expect(previousArchive(ctx.chat, 0)?.people[0].tags.features).toBe('refined features');
  });
  it('does not save an in-flight translation if the swipe changes; rolls back on failed save', async () => {
    const ctx = context();
    ctx.generateRaw.mockImplementationOnce(async () => {
      ctx.chat[0].swipe_id = 1;
      return '{"mvuTags":{"v0":"lost"}}';
    });
    await syncPortraits('林');
    expect(ctx.saveChat).not.toHaveBeenCalled();
    ctx.chat[0].swipe_id = 0;
    ctx.saveChat.mockRejectedValueOnce(new Error('failed'));
    await expect(saveArchive(ctx as unknown as STContext, 0, make())).rejects.toThrow('failed');
    expect(ctx.chat[0].extra).toEqual({ old: 'keep' });
  });
});
