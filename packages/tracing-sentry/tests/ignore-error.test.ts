import SchemaBuilder from '@pothos/core';
import TracingPlugin from '@pothos/plugin-tracing';
import * as Sentry from '@sentry/node';
import { execute, parse } from 'graphql';
import { createSentryWrapper } from '../src';

type WrapperOptions = NonNullable<Parameters<typeof createSentryWrapper>[0]>;

const errorEvents: Sentry.ErrorEvent[] = [];

beforeAll(() => {
  Sentry.init({
    dsn: 'https://public@sentry.invalid/1',
    tracesSampleRate: 1,
    defaultIntegrations: false,
    transport: () => ({
      send: async () => ({}),
      flush: async () => true,
    }),
    beforeSend: (event) => {
      errorEvents.push(event);

      return null;
    },
  });
});

beforeEach(() => {
  errorEvents.length = 0;
});

afterAll(async () => {
  await Sentry.close();
});

interface FailingQueryOptions {
  wrapper?: WrapperOptions;
  field?: WrapperOptions;
  thrown?: unknown;
}

async function runFailingQuery({
  wrapper,
  field,
  thrown = new Error('boom'),
}: FailingQueryOptions) {
  const traceResolver = createSentryWrapper(wrapper);
  const builder = new SchemaBuilder({
    plugins: [TracingPlugin],
    tracing: {
      default: true,
      wrap: (resolver, options) => traceResolver(resolver, options, field),
    },
  });

  builder.queryType({
    fields: (t) => ({
      fail: t.string({
        nullable: true,
        resolve: () => {
          throw thrown;
        },
      }),
    }),
  });

  const schema = builder.toSchema();

  await Sentry.startSpan({ name: 'operation' }, () =>
    execute({ schema, document: parse('{ fail }') }),
  );
  await Sentry.flush();
}

function capturedMessages() {
  return errorEvents.map((event) => event.exception?.values?.[0]?.value);
}

describe('ignoreError', () => {
  it('captures the error when the predicate returns false', async () => {
    await runFailingQuery({ wrapper: { ignoreError: () => false } });

    expect(capturedMessages()).toEqual(['boom']);
  });

  it('skips the capture when the predicate returns true', async () => {
    await runFailingQuery({ wrapper: { ignoreError: () => true } });

    expect(capturedMessages()).toEqual([]);
  });

  it('lets a per-field boolean replace the wrapper predicate', async () => {
    await runFailingQuery({
      wrapper: { ignoreError: () => true },
      field: { ignoreError: false },
    });

    expect(capturedMessages()).toEqual(['boom']);
  });

  it('passes a thrown non-Error value to the predicate unchanged', async () => {
    const thrown = { code: 'NOT_FOUND' };
    const seen: unknown[] = [];

    await runFailingQuery({
      thrown,
      wrapper: {
        ignoreError: (error) => {
          seen.push(error);

          return true;
        },
      },
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]).toBe(thrown);
    expect(capturedMessages()).toEqual([]);
  });
});
