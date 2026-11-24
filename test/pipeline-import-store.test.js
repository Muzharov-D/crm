import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/lib/store.js';
import { buildPipelineImport } from '../src/lib/pipeline-import.js';
import { DEAL_STAGES, DEFAULT_DICTIONARIES } from '../src/lib/spec.js';

let kvData;
let transaction;

const headers = ['', 'Тема', 'Компания', 'Продавец 1', 'Статус', 'Стадия', '25ФГ Л'];
const row = ['ID-STORE', 'Проект', 'Клиент', 'Иван', 'Активно', 'S5 Решение и КП', 2.5];

function planFor(store, operationId = 'import-operation-1') {
  return buildPipelineImport({ rows: [headers, row] }, {
    settings: store.settings, stages: store.stages(), companies: store.companies, contacts: store.contacts,
    deals: store.deals, leads: store.leads, employees: store.employees, payments: store.payments,
    companyTeam: store.companyTeam, salesTeam: store.salesTeam, dealStageHistory: store.dealStageHistory,
    leadStageHistory: store.leadStageHistory, activities: store.activities,
    currentEmployeeId: store.currentEmployee()?.id,
  }, { operationId });
}

beforeEach(async () => {
  kvData = new Map();
  transaction = vi.fn(async (payload) => {
    for (const write of payload.writes) kvData.set(write.key, write.value);
    return { ok: true, duplicate: false };
  });
  globalThis.puter = {
    env: 'web',
    kv: {
      get: vi.fn(async (key) => kvData.get(key) ?? null),
      set: vi.fn(async (key, value) => { kvData.set(key, value); return true; }),
    },
    crm: { transaction },
    fs: { write: vi.fn(), read: vi.fn(), delete: vi.fn(async () => {}) },
    auth: {
      getUser: vi.fn(async () => ({ username: 'ivan', role: 'admin' })),
      isSignedIn: () => true,
    },
  };
  kvData.set('crm:employees:v1', JSON.stringify([{ id: 'employee-ivan', name: 'Иван', username: 'ivan' }]));
  kvData.set('crm:settings:v1', JSON.stringify({ dictionaries: structuredClone(DEFAULT_DICTIONARIES), stages: DEAL_STAGES }));
});

describe('pipeline import store commit', () => {
  it('writes all linked collections atomically in pipeline mode without a deal revision', async () => {
    const store = new Store();
    await store.init();
    const plan = planFor(store);
    await store.applyPipelineImport(plan);
    expect(transaction).toHaveBeenCalledOnce();
    const payload = transaction.mock.calls[0][0];
    expect(payload).toMatchObject({ mode: 'pipeline-import', operationId: 'import-operation-1' });
    expect(payload.expectedRevision).toBeUndefined();
    expect(payload.writes.map((write) => write.key)).toContain('crm:lead-stage-history:v1');
    expect(store.deals[0]).toMatchObject({ externalId: 'ID-STORE', amountMode: 'payments', value: 2500000 });
    expect(store.payments[0]).toMatchObject({ fiscalYear: 2025, quarter: '', amount: 2500000 });
    expect(JSON.parse(kvData.get('crm:deals:v1'))[0].value).toBe(2500000);
  });

  it('restores every in-memory collection when the atomic write fails', async () => {
    const store = new Store();
    await store.init();
    const plan = planFor(store);
    transaction.mockRejectedValueOnce(new Error('network failed'));
    await expect(store.applyPipelineImport(plan)).rejects.toThrow('network failed');
    expect(store.deals).toHaveLength(0);
    expect(store.companies).toHaveLength(0);
    expect(store.payments).toHaveLength(0);
    expect(store.salesTeam).toHaveLength(0);
  });

  it('refuses to use import as a deletion path', async () => {
    const store = new Store();
    await store.init();
    await store.addCompany({ id: 'existing-company', name: 'Существующий' });
    const plan = planFor(store);
    plan.collections.companies = plan.collections.companies.filter((company) => company.id !== 'existing-company');
    await expect(store.applyPipelineImport(plan)).rejects.toThrow('не может удалять');
    expect(transaction).not.toHaveBeenCalled();
    expect(store.companyById('existing-company')).toBeTruthy();
  });
});
