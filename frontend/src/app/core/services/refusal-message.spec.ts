import { refusalMessage } from './refusal-message';

describe('refusalMessage', () => {
  it('should join the messages of every field', () => {
    const err = { error: { errors: { Email: ['Bad address.'], Username: ['Too short.', 'Not allowed.'] } } };
    expect(refusalMessage(err, 'Failed.')).toBe('Bad address. Too short. Not allowed.');
  });

  it('should prefer the single message', () => {
    expect(refusalMessage({ error: { error: 'Already used.' } }, 'Failed.')).toBe('Already used.');
  });

  it('should fall back when the answer is not readable', () => {
    for (const err of [null, new Error('x'), { error: '<html>' }, { error: null }, { error: { errors: {} } }]) {
      expect(refusalMessage(err, 'Failed.')).toBe('Failed.');
    }
  });
});
