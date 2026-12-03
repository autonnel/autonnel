import { describe, it, expect } from 'vitest';
import {
  parseAgentAccess,
  validateAgentAccessInput,
  composeToolDescription,
  AgentAccessValidationError,
  AGENT_INSTRUCTIONS_MAX,
  TOOL_NOTE_MAX,
} from './config';

const DEFAULTS = { mcpEnabled: true, restEnabled: true, instructions: '', toolNotes: {} };

describe('parseAgentAccess', () => {
  it('returns defaults when nothing is stored', () => {
    expect(parseAgentAccess(undefined, ['a'])).toEqual(DEFAULTS);
    expect(parseAgentAccess(null, ['a'])).toEqual(DEFAULTS);
  });

  it('returns defaults for a value that is not an object', () => {
    expect(parseAgentAccess('garbage', ['a'])).toEqual(DEFAULTS);
  });

  it('falls back per field and drops unknown tools and blank notes', () => {
    const out = parseAgentAccess(
      { mcpEnabled: 'no', restEnabled: false, instructions: 5, toolNotes: { a: 'x', gone: 'y', b: '  ', c: 3 } },
      ['a', 'b', 'c'],
    );
    expect(out).toEqual({ mcpEnabled: true, restEnabled: false, instructions: '', toolNotes: { a: 'x' } });
  });

  it('turns both channels back on when a stored value disables both', () => {
    const out = parseAgentAccess({ mcpEnabled: false, restEnabled: false }, []);
    expect(out.mcpEnabled || out.restEnabled).toBe(true);
  });
});

describe('validateAgentAccessInput', () => {
  const base = { mcpEnabled: true, restEnabled: true, instructions: '', toolNotes: {} };

  it('rejects both channels off', () => {
    expect(() => validateAgentAccessInput({ ...base, mcpEnabled: false, restEnabled: false }, [])).toThrow(
      AgentAccessValidationError,
    );
  });

  it('enforces the instruction length limit', () => {
    expect(() =>
      validateAgentAccessInput({ ...base, instructions: 'x'.repeat(AGENT_INSTRUCTIONS_MAX + 1) }, []),
    ).toThrow(AgentAccessValidationError);
    expect(validateAgentAccessInput({ ...base, instructions: 'x'.repeat(AGENT_INSTRUCTIONS_MAX) }, []).instructions)
      .toHaveLength(8000);
  });

  it('enforces the note length limit', () => {
    expect(() =>
      validateAgentAccessInput({ ...base, toolNotes: { a: 'x'.repeat(TOOL_NOTE_MAX + 1) } }, ['a']),
    ).toThrow(AgentAccessValidationError);
    expect(validateAgentAccessInput({ ...base, toolNotes: { a: 'x'.repeat(TOOL_NOTE_MAX) } }, ['a']).toolNotes.a)
      .toHaveLength(2000);
  });

  it('rejects a malformed body', () => {
    expect(() => validateAgentAccessInput(null, [])).toThrow(AgentAccessValidationError);
    expect(() => validateAgentAccessInput({ ...base, toolNotes: { a: 3 } }, ['a'])).toThrow(AgentAccessValidationError);
  });

  it('drops unknown tools and blank notes', () => {
    const out = validateAgentAccessInput({ ...base, toolNotes: { a: ' keep ', b: '   ', gone: 'x' } }, ['a', 'b']);
    expect(out.toolNotes).toEqual({ a: 'keep' });
  });
});

describe('composeToolDescription', () => {
  it('leaves the built-in description alone without a note', () => {
    expect(composeToolDescription('Base.', undefined)).toBe('Base.');
  });

  it('appends the operator note', () => {
    expect(composeToolDescription('Base.', 'Always pass funnelId.')).toBe(
      'Base.\n\nOperator instructions: Always pass funnelId.',
    );
  });
});
