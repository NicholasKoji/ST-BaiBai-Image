import { describe, it, expect } from 'vitest';
import { normalizeCharTagStore, createCharTagSetOp } from '@/state/charTags';
import { readPortraitSettings } from '@/state/portraitSettings';
import { parseImageTagContent, serializeImageTag } from '@/st/imageTagRegex';
import { buildNaiParameters } from '@/backends/nai';
import { effectiveNai } from '@/state/settings';
import { parseImagePlan } from './protocol';
import { entriesAtPosition } from './charAnchors';
import { portraitsFrom } from './mvu';
import {
  alignPortraits,
  composePortrait,
  positionedPortraits,
  portraitReference,
  type PortraitContext,
} from './portraits';

const entries = normalizeCharTagStore({
  version: 3,
  entries: [
    {
      name: '陆明',
      fields: { sex: '1boy', hair: 'short black hair', eyes: 'dark eyes' },
      nl: 'A 32-year-old man.',
    },
    { name: '夏青', fields: { sex: '1girl', age: '28', face: 'oval face' } },
    { name: '陈文（小文）', fields: { sex: '1boy', body: 'athletic', age: '18' } },
  ],
});
const people = portraitsFrom({
  主角: {
    基础信息: { 姓名: '陈文（小文）', 年龄: 18 },
    外貌: { 身高: '178cm', 体型: '精壮' },
    私密状态: { 提示: 'secret' },
  },
  NPC序列: {
    陆明: { 基础信息: { 年龄: 32 }, 外貌: { 身高: '175cm', 面容气质: '斯文，眉眼温软' }, 当前想法: 'secret' },
    夏青: { 基础信息: { 年龄: '28岁' }, 外貌: { 身高: '166cm', 面容气质: '瓜子脸' }, 穿着: { 配饰: '发带' } },
    阿李: { 基础信息: { 年龄: -1 }, 外貌: { 发型: 'blue hair' } },
  },
});
const auto: PortraitContext = { config: readPortraitSettings(null), people: [], locked: new Set() };
const linked: PortraitContext = { ...auto, people, config: { ...auto.config, mode: 'mvu' } };
const input = (name: string) => ({ name, tag: 'short black hair, standing', nl: 'Standing.' });
describe('portrait composition', () => {
  it('resolves conflicting face shapes in tags and prose without losing other details', () => {
    const [a, b] = alignPortraits([
      {
        name: 'A',
        tag: 'heart-shaped face, gentle eyes, oval face, smile',
        trace: 'mmaa',
        nl: 'An oval face with a smile.',
      },
      { name: 'B', tag: 'oval face, round face, round eyes', trace: 'mpa', nl: 'Soft oval face.' },
    ]);
    expect(a).toMatchObject({
      tag: 'heart-shaped face, gentle eyes, smile',
      trace: 'mma',
      nl: 'A heart-shaped face with a smile.',
    });
    expect(b).toMatchObject({ tag: 'round face, round eyes', trace: 'pa', nl: 'Soft round face.' });
  });
  it('adds a single maturity cue for a visible adult age gap, preserving explicit looks and tag-only mode', () => {
    const young = { name: 'A', tag: 'boy, 18 years old', nl: '' };
    const adult = { name: 'B', tag: 'boy, 32 years old, gentle eyes', nl: 'He wears glasses.' };
    const specific = { name: 'C', tag: 'girl, 41 years old, looks 25 years old', nl: '' };
    const cast = alignPortraits([young, adult, specific]);
    expect(cast[0]).toEqual(young);
    expect(cast[1].tag).toContain('mature facial features');
    expect(cast[1].trace).toBe('uuddu');
    expect(cast[1].nl).toContain('He wears glasses.');
    expect(cast[2]).toEqual(specific);
    expect(alignPortraits(cast)).toEqual(cast);
    expect(alignPortraits([adult])).toEqual([adult]);
    expect(alignPortraits([young, { ...adult, nl: '' }])[1].nl).toBe('');
    expect(alignPortraits([young, { ...adult, tag: adult.tag + ', youthful face' }])[1].tag).not.toContain(
      'mature facial features',
    );
  });
  it('keeps 3 independent subjects and their ages all the way into NAI V5', () => {
    const image = parseImagePlan(
      JSON.stringify({
        images: [
          {
            position: 'P1',
            tag: '2boys, 1girl',
            characters: [
              input('小文'),
              input('夏青'),
              { ...input('陆明'), visual: { features: 'gentle eyes' } },
            ],
          },
        ],
      }),
      [{ id: 'P1', sourceLine: 0, text: 'scene' }],
      1,
      1,
    ).images[0];
    image.characters = image.characters.map((c) => composePortrait(c, entries, linked));
    const stored = parseImageTagContent(serializeImageTag(image));
    expect(stored.characters).toEqual(image.characters);
    const params = buildNaiParameters(
      { ...effectiveNai(), model: 'nai-diffusion-5-full' },
      {
        prompt: stored.tag,
        characters: stored.characters,
        seed: 1,
      },
    );
    const caption = (
      params.v4_prompt as { caption: { base_caption: string; char_captions: { char_caption: string }[] } }
    ).caption;
    const cast = caption.char_captions.map((c) => c.char_caption);
    expect(cast.map((s) => s.match(/\d+ years old/g))).toEqual([
      ['18 years old'],
      ['28 years old'],
      ['32 years old'],
    ]);
    expect(cast[0]).toContain('178cm');
    expect(cast[1]).toContain('heart-shaped face');
    expect(cast[2]).toContain('gentle eyes');
    expect(cast[2].match(/short black hair/g)).toHaveLength(1);
    expect(caption.base_caption).not.toContain('years old');
    expect(JSON.stringify(params)).not.toMatch(/trace|secret|陆明/);
    expect(portraitReference(linked)).not.toContain('secret');
  });
  it('uses old nl but does not add a character to the frame or create nl in tag-only mode', () => {
    const c = composePortrait({ ...input('陆明'), nl: '' }, entries, auto);
    expect(c.tag).toContain('32 years old');
    expect(c.nl).toBe('');
    expect(composePortrait(input('其他人'), entries, auto).tag).toBe(input('其他人').tag);
  });
  it('pins only the selected field, allows clearing it, and protects global profiles', () => {
    const manual: PortraitContext = {
      ...linked,
      config: {
        ...linked.config,
        mode: 'manual',
        follow: true,
        pins: [{ name: '陆明', fields: { age: '43' } }],
      },
    };
    const c = composePortrait(
      { name: '陆明', tag: 'boy, 20 years old', nl: 'A 20-year-old man.' },
      entries,
      manual,
    );
    expect(c.tag).toContain('43 years old');
    expect(c.tag).toContain('175cm');
    expect(c.tag).not.toContain('20 years old');
    expect(c.nl).toBe('A 43-year-old man.');
    expect(composePortrait(input('陆明'), entries, { ...manual, locked: new Set(['陆明']) }).tag).toContain(
      '32 years old',
    );
    expect(composePortrait(input('陆明'), entries, linked).tag).toContain('32 years old');
  });
  it('avoids contradictory hair tags, retains unpinned fields and respects raw legacy tags', () => {
    const manual: PortraitContext = {
      ...auto,
      config: { ...auto.config, mode: 'manual', pins: [{ name: '陆明', fields: { hair: 'silver hair' } }] },
    };
    const c = composePortrait(
      { name: '陆明', tag: 'boy, black hair, blue coat', nl: 'He has short black hair.' },
      entries,
      manual,
    );
    expect(c.tag).toContain('silver hair');
    expect(c.tag).toContain('dark eyes');
    expect(c.tag).not.toContain('black hair');
    expect(c.nl).toContain('silver hair');
    const legacy = normalizeCharTagStore({
      version: 1,
      entries: [{ name: '乔', tags: '1boy, 42-year-old, blond hair' }],
    });
    expect(composePortrait(input('乔'), legacy, auto).tag).toContain('42 years old');
  });
  it('supports numeric fields, alias ambiguity, and changes at the actual story position', () => {
    const result = parseImagePlan(
      JSON.stringify({
        images: [],
        changes: [
          {
            name: '李',
            field: 'new',
            fields: { hair: 'black hair', eyes: 'blue eyes', age: 38, height: 171 },
            position: 'P1',
          },
        ],
      }),
      [{ id: 'P1', sourceLine: 0, text: 'test' }],
      0,
      1,
    );
    expect(JSON.parse(result.changes[0].value)).toMatchObject({ age: '38', height: '171' });
    const ops = [{ op: createCharTagSetOp('夏青', 'age', '33', 'five years later')!, sourceLine: 4 }];
    const end = positionedPortraits(
      { ...linked, people: portraitsFrom({ 角色: { 夏青: { 年龄: 33 } } }) },
      ops,
    );
    expect(composePortrait(input('夏青'), entriesAtPosition(entries, ops, 1), end).tag).toContain(
      '28 years old',
    );
    expect(composePortrait(input('夏青'), entriesAtPosition(entries, ops, 4), auto).tag).toContain(
      '33 years old',
    );
    const ambiguous = people.map((p) => ({ ...p, aliases: ['小李'] }));
    expect(composePortrait(input('小李'), entries, { ...linked, people: ambiguous }).tag).not.toContain(
      'years old',
    );
  });
});
