'use client';

import React, { useState } from 'react';
import type { AiQueryResponse } from '@fleetos/shared-types';
import {
  Button,
  ErrorBanner,
  InfoBanner,
  PageHeader,
  Panel,
  StatusBadge,
} from '@/components/ui/DesignSystem';
import { ApiClientError } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';

const SUGGESTED_QUESTIONS = [
  'Which vehicles are currently inactive?',
  'Which vehicles need maintenance?',
  'Which trips are delayed?',
  'Show vehicles with upcoming document expiry.',
  'Compare fuel expenses between two months.',
];

export default function AiAssistantPage() {
  const { apiCall } = useAuth();
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState<Array<{ q: string; res: AiQueryResponse }>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submitQuestion = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiCall<AiQueryResponse>('/ai/query', {
        method: 'POST',
        body: { question: trimmed },
      });
      setHistory((prev) => [{ q: trimmed, res }, ...prev]);
      setQuestion('');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to process AI query.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="AI Fleet Assistant"
        description="Controlled, permission-scoped operational intelligence grounded strictly in your organization's authorized data."
      />
      <InfoBanner message="The AI Assistant executes fixed RBAC-checked queries only. It cannot access other tenants, run raw SQL, or mutate fleet records without confirmation." />
      {error ? <ErrorBanner message={error} /> : null}

      <Panel title="Ask FleetOS">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitQuestion(question);
          }}
          className="flex gap-2"
        >
          <input
            required
            minLength={3}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about inactive vehicles, maintenance due, delayed trips, document expiries, or fuel..."
            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <Button type="submit" disabled={loading}>
            {loading ? 'Querying...' : 'Ask'}
          </Button>
        </form>

        <div className="mt-3 flex flex-wrap gap-2">
          {SUGGESTED_QUESTIONS.map((sq) => (
            <button
              key={sq}
              type="button"
              onClick={() => void submitQuestion(sq)}
              className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              {sq}
            </button>
          ))}
        </div>
      </Panel>

      <div className="space-y-4">
        {history.map((item, idx) => (
          <Panel
            key={idx}
            title={item.q}
            rightAction={<StatusBadge label={item.res.dataSource} />}
          >
            <p className="text-sm text-slate-800">{item.res.answer}</p>
            <div className="mt-2 flex flex-wrap gap-2 text-[11px] text-slate-500">
              {item.res.providerUsed ? (
                <StatusBadge label={`PROVIDER: ${item.res.providerUsed}`} tone="neutral" />
              ) : null}
              {item.res.dataFreshness ? (
                <StatusBadge
                  label={item.res.dataFreshness}
                  tone={item.res.dataFreshness === 'LIVE_DB' ? 'success' : item.res.dataFreshness === 'BLOCKED' ? 'danger' : 'warning'}
                />
              ) : null}
              <span>Queried: {new Date(item.res.generatedAt).toLocaleString()}</span>
            </div>
            {item.res.metrics && Object.keys(item.res.metrics).length > 0 ? (
              <div className="mt-3 grid gap-2 sm:grid-cols-3">
                {Object.entries(item.res.metrics).map(([k, v]) => (
                  <div key={k} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                    <p className="text-slate-500">{k}</p>
                    <p className="font-semibold text-slate-900">{String(v)}</p>
                  </div>
                ))}
              </div>
            ) : null}
            {item.res.citations.length > 0 ? (
              <div className="mt-3 flex flex-wrap gap-2 text-xs text-slate-500">
                {item.res.citations.map((c, ci) => (
                  <span key={ci} className="rounded bg-slate-100 px-2 py-0.5">
                    Source: {c.label} {c.count !== undefined ? `(${c.count})` : ''}
                    {c.toolName ? ` · tool: ${c.toolName}` : ''}
                  </span>
                ))}
              </div>
            ) : null}
          </Panel>
        ))}
      </div>
    </div>
  );
}
