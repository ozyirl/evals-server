import { parseCorsOrigins } from './cors';

describe('parseCorsOrigins', () => {
  it('defaults to the local frontend when unset or blank', () => {
    expect(parseCorsOrigins(undefined)).toEqual(['http://localhost:3000']);
    expect(parseCorsOrigins(' , ')).toEqual(['http://localhost:3000']);
  });

  it('keeps a single origin', () => {
    expect(parseCorsOrigins('https://evals.example.com')).toEqual([
      'https://evals.example.com',
    ]);
  });

  it('splits a comma-separated list, trimming spaces and trailing slashes', () => {
    expect(
      parseCorsOrigins(' https://evals.example.com/ , http://localhost:3000'),
    ).toEqual(['https://evals.example.com', 'http://localhost:3000']);
  });
});
