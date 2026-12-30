import { afterEach, describe, expect, it, vi } from 'vitest';
import { portraitSession, readPortraitSettings, type PortraitSettings } from '@/state/portraitSettings';
import { saveArchive, syncPortraits, generateProfile } from '@/state/mvuSync';
import {
  FIXED_FIELDS,
  emptyCharFields,
  deriveCharTags,
  savedProfiles,
  profileGaps,
  charTagLib,
} from '@/state/charTags';
import { readCompletion } from './englishProfile';
import { buildNaiParameters } from '@/backends/nai';
import { effectiveNai } from '@/state/settings';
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
  charTagLib.entries = [];
  portraitSession.chatId = '';
});

describe('MVU long-term appearance', () => {
  const draft = () => ({ name: '林', fields: emptyCharFields(), raw: '', nl: '' });
  const design = () => ({
    fields: {
      ...Object.fromEntries(FIXED_FIELDS.map((f) => [f, 'distinct feature'])),
      age: '44',
      apparentAge: '36',
      height: 188,
      weight: '68',
      sex: '1boy',
      proportions: 'long torso',
      measurements: 'balanced waist and chest',
      muscle: 'defined arms',
      features: 'refined features',
      outfit: 'unwanted coat',
      accessories: 'hat',
    },
    nl: 'A man with refined features.',
    parts: { p0: 'light spot', p1: 'fine lines' },
  });
  it('writes a complete English profile to the real library only on save, and uses it in NAI', async () => {
    const ctx = context();
    const model = design();
    const first = { ...model, fields: { ...model.fields, muscle: '缺项', proportions: '' } };
    ctx.generateRaw.mockResolvedValueOnce(JSON.stringify(first)).mockResolvedValueOnce(
      JSON.stringify({
        fields: { muscle: 'defined arms', proportions: 'long torso' },
      }),
    );
    const result = await generateProfile(draft());
    expect(FIXED_FIELDS.length).toBe(28);
    expect(ctx.generateRaw).toHaveBeenCalledTimes(2);
    expect(ctx.saveChat).not.toHaveBeenCalled();
    expect(JSON.stringify(ctx.generateRaw.mock.calls[0])).not.toMatch(/TEMP_|CLOTHING|THOUGHT|OTHER_PERSON/);
    expect(profileGaps(result.fields)).toEqual([]);
    expect(result.fields).toMatchObject({
      age: '36',
      height: '175',
      weight: '68',
      muscle: 'defined arms',
      outfit: '',
      accessories: '',
    });
    const edited = { ...draft(), fields: result.fields, nl: result.nl };
    await result.save(edited);
    expect(savedProfiles(ctx.chat[0])).toHaveLength(1);
    expect(ctx.saveChat).toHaveBeenCalledOnce();
    expect(previousArchive(ctx.chat, 0)?.people[0].parts[0].tag).toBe('light spot');
    expect(charTagLib.entries[0].fields).toEqual(result.fields);
    const base = { ...draft(), source: 'manual' as const, desc: '', history: [] };
    const reload = deriveCharTags([base], JSON.parse(JSON.stringify(ctx.chat)));
    expect(reload[0].history.some((h) => h.field === 'muscle')).toBe(true);
    expect(deriveCharTags([base], ctx.chat, 0)[0].fields.muscle).toBe('');
    const cast = composePortrait(
      { name: '林', tag: 'smile', nl: '', visual: { features: 'wrong phrase' } },
      reload,
      { people, locked: new Set(), config: cfg },
    );
    const params = buildNaiParameters(
      { ...effectiveNai(), model: 'nai-diffusion-5-full' },
      { prompt: 'park', characters: [cast], seed: 1 },
    );
    const actual = JSON.stringify(params.v4_prompt);
    expect(actual).toContain('long torso');
    expect(actual).toContain('defined arms');
    expect(actual).toContain('balanced waist and chest');
    expect(actual).not.toMatch(/wrong phrase|light spot|looks 36|[\u3400-\u9fff]/);
  });
  it('honors pinned values, preserves optional identity, and rejects invalid translations', () => {
    const input = draft();
    input.fields.alias = '小林';
    const bad = { ...design(), fields: { ...design().fields, measurements: 'N/A', beard: '中文' } };
    const result = readCompletion(bad, make().people[0], input, { age: '48', hair: 'black hair' });
    expect(result.fields).toMatchObject({ age: '48', hair: 'black hair', alias: '小林' });
    expect(result.missing).toEqual(expect.arrayContaining(['measurements', 'beard']));
  });
  it('preserves the first actor when saving another and rejects stale drafts', async () => {
    const ctx = context();
    ctx.generateRaw.mockResolvedValue(JSON.stringify(design()));
    const first = await generateProfile(draft());
    const stale = await generateProfile(draft());
    await first.save({ ...draft(), fields: first.fields, nl: first.nl });
    await expect(stale.save({ ...draft(), fields: first.fields, nl: first.nl })).rejects.toThrow('变化');
    const second = await generateProfile({ ...draft(), name: '何' });
    await second.save({ ...draft(), name: '何', fields: second.fields, nl: second.nl });
    expect(savedProfiles(ctx.chat[0]).map((op) => op.name)).toEqual(['林', '何']);
    expect(charTagLib.entries).toHaveLength(2);
  });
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
    await expect(generateProfile({ name: '林', fields: emptyCharFields(), raw: '', nl: '' })).rejects.toThrow(
      '未补齐',
    );
    expect(ctx.generateRaw).toHaveBeenCalledTimes(2);
    expect(ctx.saveChat).not.toHaveBeenCalled();
  });
  it('does not save an in-flight translation if the swipe changes; rolls back on failed save', async () => {
    const ctx = context();
    ctx.generateRaw.mockImplementationOnce(async () => {
      ctx.chat[0].swipe_id = 1;
      return '{"mvuTags":{"v0":"lost"}}';
    });
    await expect(generateProfile({ name: '林', fields: emptyCharFields(), raw: '', nl: '' })).rejects.toThrow(
      '变化',
    );
    expect(ctx.saveChat).not.toHaveBeenCalled();
    ctx.chat[0].swipe_id = 0;
    ctx.saveChat.mockRejectedValueOnce(new Error('failed'));
    await expect(saveArchive(ctx as unknown as STContext, 0, make())).rejects.toThrow('failed');
    expect(ctx.chat[0].extra).toEqual({ old: 'keep' });
  });
});
