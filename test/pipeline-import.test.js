import { describe, expect, it } from 'vitest';
import { readFile, readdir } from 'node:fs/promises';
import * as XLSX from 'xlsx';
import {
  PIPELINE_FIELDS, autoPipelineMapping, buildPipelineImport, paymentColumns, pipelineSheetRows,
} from '../src/lib/pipeline-import.js';
import { DEAL_STAGES, DEFAULT_DICTIONARIES, dealTotals } from '../src/lib/spec.js';

const employees = [
  { id: 'employee-ivan', name: 'Иван', username: 'ivan' },
  { id: 'employee-petr', name: 'Пётр', username: 'petr' },
];

function context(patch = {}) {
  return {
    settings: { dictionaries: structuredClone(DEFAULT_DICTIONARIES) }, stages: DEAL_STAGES,
    companies: [], contacts: [], deals: [], leads: [], employees, payments: [],
    companyTeam: [], salesTeam: [], dealStageHistory: [], leadStageHistory: [], activities: [],
    currentEmployeeId: 'employee-ivan', ...patch,
  };
}

const headers = [
  '', 'Тема', 'Продукт', 'Подпродукт', 'Компания', 'ИНН', 'Продавец 1', 'Продавец 2',
  'Sales Партнер', 'Команда клиента', 'Экономический покупатель', 'Кто продвигает и что сделал',
  'Статус', 'Стадия', 'Что клиент вложил', 'Бюджет', 'Тип покупки', 'События',
  '25ФГ Л', '27Q1 Р', '28 Q4 О', '27ФГ', '27ФГ В',
];

function pipelineRow(id, patch = {}) {
  const row = [
    id, 'Внедрение', 'Платформа', 'CRM', 'Клиент', '1234567890', 'Иван', 'Пётр',
    'Партнёр | Мария(консультант)', 'Вячеслав(руководитель проекта)', 'Анна', 'Анна — согласовала пилот',
    'Активно', 'S5 Решение и КП', 'Время команды', 'Заявлен', 'Прямая', 'Провели встречу',
    0, 1.5, 2, 999, 888,
  ];
  for (const [header, value] of Object.entries(patch)) row[headers.indexOf(header)] = value;
  return row;
}

describe('full pipeline import plan', () => {
  it('recognizes only source money columns and preserves an unknown annual quarter', () => {
    const columns = paymentColumns(['25ФГ Л', '27Q1 Р', '28 Q4 О', '27ФГ', '27ФГ В', '27Q1 акты']);
    expect(columns.map((column) => column.header)).toEqual(['25ФГ Л', '27Q1 Р', '28 Q4 О']);
    expect(columns[0]).toMatchObject({ fiscalYear: 2025, quarter: '', letter: 'Л' });
    expect(columns[1]).toMatchObject({ fiscalYear: 2027, quarter: 'Q1', letter: 'Р' });
  });

  it('creates linked entities, separates partner representatives and ignores calculated totals', () => {
    const second = pipelineRow('ID-002', { '25ФГ Л': '', '27Q1 Р': 1, '28 Q4 О': '' });
    const plan = buildPipelineImport({ rows: [headers, pipelineRow('ID-001'), second] }, context());
    expect(plan.summary).toMatchObject({ ready: 2, created: 2, errors: 0 });
    expect(plan.collections.deals).toHaveLength(2);
    expect(plan.collections.companies.map((company) => company.name).sort()).toEqual(['Клиент', 'Партнёр']);
    expect(plan.collections.contacts.map((contact) => contact.name).sort()).toEqual(['Анна', 'Вячеслав', 'Мария']);
    expect(plan.collections.payments).toHaveLength(4);
    expect(plan.collections.payments[0]).toMatchObject({ fiscalYear: 2025, quarter: '', amount: 0 });
    expect(plan.collections.payments.map((payment) => payment.amount)).toEqual([0, 1500000, 2000000, 1000000]);

    const first = plan.collections.deals.find((deal) => deal.externalId === 'ID-001');
    const partnerContact = plan.collections.contacts.find((contact) => contact.name === 'Мария');
    const anna = plan.collections.contacts.find((contact) => contact.name === 'Анна');
    expect(first.qualification).toMatchObject({ clientInvestment: 'time', budget: 'declared', purchaseType: 'direct' });
    expect(first.contacts.find((participant) => participant.contactId === anna.id).role)
      .toBe('Экономический покупатель, Чемпион');
    expect(first.contacts.some((participant) => participant.contactId === partnerContact.id)).toBe(false);
    expect(plan.collections.salesTeam.some((member) => member.dealId === first.id && member.contactId === partnerContact.id)).toBe(true);
    expect(plan.collections.companyTeam.find((team) => team.contactId === anna.id).comment).toContain('согласовала пилот');
    expect(dealTotals(first.id, plan.collections.payments).total).toBe(3500000);
    expect(plan.summary.amountRubles).toBe(4500000);
    expect(plan.collections.activities).toHaveLength(2);
  });

  it('reimports by source and external id without duplicating any linked records', () => {
    const input = { rows: [headers, pipelineRow('ID-001')] };
    const first = buildPipelineImport(input, context());
    const second = buildPipelineImport(input, context(first.collections));
    expect(second.summary.created).toBe(0);
    expect(second.summary.updated).toBe(1);
    expect(second.summary.companiesCreated).toBe(0);
    expect(second.summary.contactsCreated).toBe(0);
    expect(second.summary.paymentsCreated).toBe(0);
    for (const key of ['companies', 'contacts', 'deals', 'payments', 'companyTeam', 'salesTeam', 'activities']) {
      expect(second.collections[key].map((row) => row.id).sort())
        .toEqual(first.collections[key].map((row) => row.id).sort());
    }
  });

  it('rolls back every entity created for an invalid row while keeping valid rows', () => {
    const bad = pipelineRow('ID-BAD', { 'Статус': 'Завершено', 'Компания': 'Ошибочная', '25ФГ Л': 7 });
    const plan = buildPipelineImport({ rows: [headers, pipelineRow('ID-001'), bad] }, context());
    expect(plan.summary).toMatchObject({ ready: 1, errors: 1 });
    expect(plan.rows[1].errors[0].message).toContain('противоречит');
    expect(plan.collections.deals.map((deal) => deal.externalId)).toEqual(['ID-001']);
    expect(plan.collections.companies.some((company) => company.name === 'Ошибочная')).toBe(false);
    expect(plan.collections.payments.every((payment) => payment.externalKey.includes('ID-001'))).toBe(true);
  });

  it('keeps S0 out of deals or imports it explicitly as a lead with history', () => {
    const leadRow = pipelineRow('LEAD-1', { 'Стадия': 'S0 Лид', 'Статус': 'Новый' });
    const input = { rows: [headers, leadRow] };
    const skipped = buildPipelineImport(input, context());
    expect(skipped.summary).toMatchObject({ skipped: 1, created: 0 });
    expect(skipped.collections.leads).toHaveLength(0);

    const imported = buildPipelineImport(input, context(), { leadAction: 'lead' });
    expect(imported.summary).toMatchObject({ leadsCreated: 1, created: 0, errors: 0 });
    expect(imported.collections.deals).toHaveLength(0);
    expect(imported.collections.leads[0]).toMatchObject({ externalId: 'LEAD-1', stage: 'l2', status: 'Новый' });
    expect(imported.collections.leadStageHistory).toHaveLength(1);
    expect(imported.collections.payments).toHaveLength(0);
  });

  it('requires a manual choice for ambiguous companies and honors that choice', () => {
    const existing = [
      { id: 'company-a', name: 'Клиент', inn: '111' },
      { id: 'company-b', name: 'Клиент', inn: '222' },
    ];
    const input = { rows: [headers, pipelineRow('ID-001', { 'Sales Партнер': '', 'Команда клиента': '', 'Экономический покупатель': '', 'Кто продвигает и что сделал': '' })] };
    const conflict = buildPipelineImport(input, context({ companies: existing }));
    const issue = conflict.rows[0].errors.find((error) => error.code === 'COMPANY_CONFLICT');
    expect(issue.candidates.map((candidate) => candidate.id)).toEqual(['company-a', 'company-b']);
    expect(conflict.collections.deals).toHaveLength(0);

    const resolved = buildPipelineImport(input, context({ companies: existing }), {
      companyChoices: { [issue.choiceKey]: 'company-b' },
    });
    expect(resolved.summary.errors).toBe(0);
    expect(resolved.collections.deals[0].companyId).toBe('company-b');
    expect(resolved.collections.companies).toHaveLength(2);
  });
});

describe('attached pipeline workbook', () => {
  it('reads the two real rows, all money columns and the known closure contradiction', async () => {
    const files = await readdir('/mnt/agents/upload');
    const filename = files.find((name) => name.normalize('NFC') === 'очищенный(1).xlsx');
    expect(filename).toBeTruthy();
    const book = XLSX.read(await readFile(`/mnt/agents/upload/${filename}`), { type: 'buffer', cellDates: true });
    const { rows } = pipelineSheetRows(book, 'Пайплайн 2027ФГ');
    const mapping = autoPipelineMapping(rows[0]);
    expect(PIPELINE_FIELDS.every((field) => mapping[field.key] >= 0)).toBe(true);
    expect(paymentColumns(rows[0])).toHaveLength(28);
    const sellers = new Set(rows.slice(1).flatMap((row) => [row[mapping.seller1], row[mapping.seller2]])
      .map((value) => String(value || '').trim()).filter(Boolean));
    const plan = buildPipelineImport({ rows }, context({
      employees: [...sellers].map((name, index) => ({ id: `source-employee-${index}`, name })),
    }));
    expect(plan.rows).toHaveLength(2);
    expect(plan.rows[0]).toMatchObject({ externalId: 'ID-001', action: 'create' });
    expect(plan.rows[1]).toMatchObject({ externalId: 'ID-002', action: 'error', sourceAmountMillions: 20 });
    expect(plan.rows[1].payments.map((payment) => payment.amount)).toEqual([10000000, 10000000]);
    expect(plan.rows[1].errors.some((error) => error.message.includes('противоречит открытой стадии'))).toBe(true);
    expect(plan.collections.payments).toHaveLength(0);
  });
});
