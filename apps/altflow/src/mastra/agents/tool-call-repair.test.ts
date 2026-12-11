import { afterEach, describe, expect, it, vi } from 'vitest';
import { repairToolCallInput } from './tool-call-repair';

afterEach(() => vi.restoreAllMocks());

describe('repairToolCallInput', () => {
  it('returns valid input unchanged', () => {
    const input = '{"question":"选哪个方向？"}';
    expect(repairToolCallInput(input, 'ask_user')).toBe(input);
  });

  it('merges properties written after an early close', () => {
    const repaired = repairToolCallInput('{"question":"选哪个？"},"title":"方向"}', 'ask_user');
    expect(JSON.parse(repaired)).toEqual({ question: '选哪个？', title: '方向' });
  });

  // Shape seen on dev 2026-12-11: ask_user closed with `}]` as if the question sat in an array, then added `title`.
  it('merges properties written after an early close with stray array closers', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const input =
      '{"options": [{"label": "甲"}, {"label": "乙"}], "previewId": "work-ab12cd34", "question": "选哪个？"}], "title": "方向"}';
    const repaired = repairToolCallInput(input, 'ask_user');
    expect(JSON.parse(repaired)).toEqual({
      options: [{ label: '甲' }, { label: '乙' }],
      previewId: 'work-ab12cd34',
      question: '选哪个？',
      title: '方向',
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps the early properties when the trailing ones repeat a key', () => {
    const repaired = repairToolCallInput('{"question":"前"}]},"question":"后","title":"方向"}', 'ask_user');
    expect(JSON.parse(repaired)).toEqual({ question: '前', title: '方向' });
  });

  it('returns the original input when it cannot be repaired', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const input = '{"question": "选哪个？"}] 多余的文字';
    expect(repairToolCallInput(input, 'ask_user')).toBe(input);
    expect(warn).toHaveBeenCalledOnce();
  });
});
