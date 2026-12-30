import { afterEach, describe, expect, it, vi } from 'vitest';
import { profileOp } from '@/autoTag/englishProfile';
import type { ImageCharacterPrompt } from '@/autoTag/protocol';
import { buildNaiParameters } from '@/backends/nai';
import { parseImageTagContent, serializeImageTag } from '@/st/imageTagRegex';
import {
  BBI_CHAR_EXTRA_KEY, createCharTagSetOp, deriveCharTags, emptyCharFields, FIXED_FIELDS,
  makeCharTagFloorDelta, type CharTagAutoOp,
} from '@/state/charTags';
import { readPortraitSettings } from '@/state/portraitSettings';
import { effectiveNai } from '@/state/settings';
import { floorCharacters, refreshCharacters } from './characterPrompts';

function profile(name: string, age: string, hair = 'black hair') {
  const fields = emptyCharFields();
  for (const key of FIXED_FIELDS) fields[key] = 'distinct ' + key;
  Object.assign(fields, {
    sex: '1boy', age, apparentAge: age, height: '175', weight: '69', hair,
    face: 'oval face', muscle: 'defined arms, toned back', alias: 'guest',
  });
  return profileOp(name, fields, '');
}
function floor(ops: CharTagAutoOp[], swipe = 0) {
  return {
    name: 'assistant', is_user: false, is_system: false, mes: 'story', swipe_id: swipe,
    extra: { [BBI_CHAR_EXTRA_KEY]: makeCharTagFloorDelta(ops, swipe) },
  };
}
const old: ImageCharacterPrompt = {
  name: 'B', tag: 'boy, 19 years old, 169cm, youthful, red hair, suit, running, silver ring',
  trace: 'mmmtfaau', nl: 'A 19-year-old man with a round face is running.',
};
const before = { ...old, name: 'A' };
const config = readPortraitSettings(null);
const unlocked = new Set<string>();
const entries = deriveCharTags([], [floor([profile('A', '18'), profile('B', '32')])]);
afterEach(() => vi.unstubAllGlobals());

describe('refresh the NAI character prompts before drawing', () => {
  it('replaces the old appearance on each draw, preserving the scene, frame membership and story', () => {
    const ctx = { getCurrentChatId: () => 'here', chat: [
      floor([]), floor([profile('A', '18'), profile('B', '32'), profile('C', '41')], 2),
      floor([profile('B', '48', 'white hair')]),
    ] };
    vi.stubGlobal('window', { SillyTavern: { getContext: () => ctx } });
    const raw = serializeImageTag({ tag: 'park', nl: 'Sunny.', negative: '', size: 'portrait', characters: [before, old] });
    const input = parseImageTagContent(raw);
    const draw = () => floorCharacters(input.characters, 'here', 1, 2);
    const cast = draw();
    expect(cast.map(c => c.name)).toEqual(['A', 'B']);
    expect(cast[1].trace?.length).toBe(cast[1].tag.split(',').length);
    expect(cast[1].trace).toMatch(/aau$/);
    const params = buildNaiParameters({ ...effectiveNai(), model: 'nai-diffusion-5-full' },
      { prompt: input.tag, characters: cast, seed: 3 });
    const { caption } = params.v4_prompt as {
      caption: { base_caption: string; char_captions: { char_caption: string }[] };
    };
    expect(caption.base_caption).not.toMatch(/years old|black hair/);
    const [young, adult] = caption.char_captions.map(x => x.char_caption);
    expect(young).toContain('18 years old');
    expect(adult).toContain('32 years old, mature facial features');
    expect(adult).toContain('defined arms, toned back');
    expect(adult).toContain('69 kg');
    expect(adult).toContain('suit, running, silver ring');
    expect(adult).toContain('A 32-year-old man with an oval face is running.');
    expect(adult).not.toMatch(/19.year|48.year|white hair|red hair|169cm|youthful|trace/);
    expect(refreshCharacters(cast, entries, config, unlocked)).toEqual(cast);
    ctx.chat[1] = floor([profile('B', '36', 'silver hair')], 2);
    expect(draw()[1].tag).toContain('silver hair');
    expect(input).toEqual(parseImageTagContent(raw));
    expect(floorCharacters(input.characters, 'other', 1, 2)).toBe(input.characters);
    expect(floorCharacters(input.characters, 'here', 1, 1)).toBe(input.characters);
    expect(floorCharacters(input.characters, 'here', 0, 0)).toBe(input.characters);
  });

  it('keeps the hair at the correct point in a scene with a permanent change', () => {
    const ops = [createCharTagSetOp('B', 'hair', 'silver hair')!];
    const current = deriveCharTags(entries, [floor(ops)]);
    for (const hair of ['black hair', 'silver hair']) {
      const scene = { ...old, tag: old.tag.replace('red hair', hair) };
      const [result] = refreshCharacters([scene], current, config, unlocked, ops);
      expect(result.tag.match(/(?:black|silver) hair/g)).toEqual([hair]);
    }
  });

  it('honors pins, global locks, unique aliases and hand-written scene additions', () => {
    const manual = { ...config, mode: 'manual' as const, pins: [{ name: 'B', fields: { hair: 'grey hair' } }] };
    const guest = { name: 'guest', tag: '1boy, 19 years old, 71 kg, umbrella, walking', nl: '' };
    const [c] = refreshCharacters([guest], entries.slice(1), manual, unlocked);
    expect(c.tag).toContain('grey hair');
    expect(c.tag).not.toMatch(/71 kg|black hair|19 years old/);
    expect(c.tag).toContain('umbrella, walking');
    expect(c.trace).toMatch(/uu$/);
    expect(refreshCharacters([old], entries, manual, new Set(['B']))[0].tag).toContain('black hair');
    expect(refreshCharacters([guest], entries, config, unlocked)[0]).toBe(guest);
    const partial = profile('B', '32');
    partial.fields.eyes = '';
    const incomplete = deriveCharTags([], [floor([partial])]);
    expect(refreshCharacters([old], incomplete, config, unlocked)[0]).toBe(old);
  });
});
