/** Full-funnel XLSX migration: parsing, matching, preview and an idempotent write plan. */
import * as XLSX from 'xlsx';
import { uid, todayISO } from './util.js';
import { parseDateLoose, parseMoney } from './csv.js';
import { DEAL_STAGES, dictionary, normalizePayment } from './spec.js';
import { composeDealName, normalizeSalesTeam, newStageEntry } from './mvp.js';
import { validateClosure, isFinalStage, moscowDate, WINNER_NONE, WINNER_UNKNOWN } from './deal-workflow.js';
import { MAX_DEAL_CONTACTS } from './deal-contacts.js';

export const PIPELINE_IMPORT_SOURCE = 'pipeline-xlsx';
export const PIPELINE_IMPORT_KIND = 'crm-pipeline-import-v1';
export const PAYMENT_TYPE_DEFAULTS = { Л: 'Лицензия', Р: 'Работа', О: 'Железо' };

const clean = (value) => String(value ?? '').trim();
const norm = (value) => clean(value).toLowerCase().replace(/ё/g, 'е').replace(/[^a-z0-9а-я]+/g, '');
const headerNorm = (value) => clean(value).toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
const has = (value) => clean(value) !== '';
const clone = (value) => structuredClone(value);
const list = (value) => Array.isArray(value) ? value : [];
const title = (value) => {
  const text = clean(value);
  return text ? text[0].toUpperCase() + text.slice(1).toLowerCase() : '';
};
const splitValues = (value) => clean(value).split(/[;\n]+/).map((v) => v.trim()).filter(Boolean);
const choiceKey = (rowNumber, field) => `${rowNumber}:${field}`;
export const pipelineDictionaryKey = (key, raw) => `${key}:${norm(raw)}`;
const dictionaryKey = pipelineDictionaryKey;

export const PIPELINE_FIELDS = [
  { key: 'externalId', label: 'ID строки', aliases: ['ID строки', 'ID', 'Внешний ID', 'Код'] },
  { key: 'startDate', label: 'Начало', aliases: ['Начало', 'Дата создания'] },
  { key: 'topic', label: 'Тема', aliases: ['Тема', 'Название проекта'] },
  { key: 'product', label: 'Продукт', aliases: ['Продукт'] },
  { key: 'subproduct', label: 'Подпродукт', aliases: ['Подпродукт'] },
  { key: 'company', label: 'Компания', aliases: ['Компания', 'Контрагент', 'Клиент'] },
  { key: 'inn', label: 'ИНН', aliases: ['ИНН'] },
  { key: 'seller1', label: 'Продавец 1', aliases: ['Продавец 1', 'Ответственный'] },
  { key: 'seller2', label: 'Продавец 2', aliases: ['Продавец 2'] },
  { key: 'salesPartner', label: 'Sales Партнер', aliases: ['Sales Партнер', 'Sales Партнёр'] },
  { key: 'salesPartner2', label: 'Sales Партнер 2', aliases: ['Sales Партнер 2', 'Sales Партнёр 2'] },
  { key: 'techPartner', label: 'Тех партнер', aliases: ['Тех партнер', 'Тех партнёр'] },
  { key: 'status', label: 'Статус', aliases: ['Статус'] },
  { key: 'updated', label: 'Апдейт', aliases: ['Апдейт', 'Дата обновления'] },
  { key: 'events', label: 'События', aliases: ['События', 'История'] },
  { key: 'source', label: 'Источник', aliases: ['Источник'] },
  { key: 'channel', label: 'Канал', aliases: ['Канал'] },
  { key: 'userCount', label: 'Количество пользователей', aliases: ['Количество пользователей'] },
  { key: 'crmPresence', label: 'Есть в CRM', aliases: ['Есть в CRM'] },
  { key: 'probabilityCategory', label: 'Ставка', aliases: ['Ставка', 'Категория вероятности'] },
  { key: 'probabilityPercent', label: 'Ставка, %', aliases: ['Ставка, %', 'Индивидуальная вероятность'] },
  { key: 'contractPeriod', label: 'Договор', aliases: ['Договор'] },
  { key: 'stage', label: 'Стадия', aliases: ['Стадия', 'Этап'] },
  { key: 'nextStepDate', label: 'Дата след. шага', aliases: ['Дата след. шага', 'Дата следующего шага'] },
  { key: 'clientTeam', label: 'Команда клиента', aliases: ['Команда клиента'] },
  { key: 'economicBuyer', label: 'Экономический покупатель', aliases: ['Экономический покупатель'] },
  { key: 'champion', label: 'Кто продвигает и что сделал', aliases: ['Кто продвигает и что сделал', 'Чемпион'] },
  { key: 'externalDeadline', label: 'Внешний срок', aliases: ['Внешний срок'] },
  { key: 'clientInvestment', label: 'Что клиент вложил', aliases: ['Что клиент вложил', 'Вложения клиента'] },
  { key: 'budget', label: 'Бюджет', aliases: ['Бюджет'] },
  { key: 'purchaseType', label: 'Тип покупки', aliases: ['Тип покупки'] },
  { key: 'competitors', label: 'Кто ещё в игре', aliases: ['Кто ещё в игре', 'Конкуренты'] },
  { key: 'risks', label: 'Что снижает и что делать', aliases: ['Что снижает и что делать', 'Риски'] },
  { key: 'outcome', label: 'Исход', aliases: ['Исход', 'Результат'] },
  { key: 'closedOn', label: 'Дата закрытия', aliases: ['Дата закрытия'] },
  { key: 'closeReason', label: 'Причина закрытия', aliases: ['Причина закрытия'] },
  { key: 'winner', label: 'Кто выиграл', aliases: ['Кто выиграл', 'Победитель'] },
];

export function autoPipelineMapping(headers) {
  const normalized = headers.map(norm);
  const taken = new Set();
  const mapping = {};
  for (const field of PIPELINE_FIELDS) {
    const aliases = [field.label, ...field.aliases].map(norm);
    let index = normalized.findIndex((header, i) => !taken.has(i) && aliases.includes(header));
    if (index < 0) index = normalized.findIndex((header, i) => !taken.has(i) && header && aliases.some((a) => header.includes(a)));
    mapping[field.key] = index;
    if (index >= 0) taken.add(index);
  }
  // The source workbook deliberately leaves the ID header blank.
  if (mapping.externalId < 0 && !clean(headers[0])) mapping.externalId = 0;
  return mapping;
}

export function paymentColumns(headers) {
  const out = [];
  headers.forEach((raw, index) => {
    const header = headerNorm(raw).replace(/фг/g, ' ').replace(/\s+/g, ' ').trim();
    const match = header.match(/^(\d{2})\s*(?:(q[1-4])\s*)?([лро])$/i);
    if (!match) return;
    const letter = match[3].toUpperCase();
    out.push({ index, header: clean(raw).replace(/\n/g, ' '), fiscalYear: 2000 + Number(match[1]),
      quarter: match[2]?.toUpperCase() || '', letter });
  });
  return out;
}

export async function readPipelineWorkbook(file) {
  return XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
}

export function pipelineSheetRows(book, sheetName = book?.SheetNames?.[0]) {
  const sheet = book?.Sheets?.[sheetName];
  if (!sheet) throw new Error('Лист не найден');
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true });
  if (!rows.length || !rows[0].some(has)) throw new Error('На листе нет строки заголовков');
  return { sheetName, rows };
}

function iso(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return moscowDate(value);
  if (typeof value === 'number' && Number.isFinite(value)) {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed) return `${parsed.y}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
  }
  return parseDateLoose(clean(value)) || '';
}

function moneyCell(value) {
  if (!has(value)) return { empty: true };
  const text = clean(value);
  if (/^#(REF!|NAME\?|VALUE!|DIV\/0!|N\/A)/i.test(text)) return { error: 'Ошибка формулы исходного Excel' };
  if (typeof value !== 'number' && !/\d/.test(text)) return { error: 'Не удалось прочитать денежное значение' };
  const millions = typeof value === 'number' ? value : parseMoney(text);
  if (!Number.isFinite(millions)) return { error: 'Не удалось прочитать денежное значение' };
  return { millions, amount: Math.round(millions * 1_000_000 * 100) / 100 };
}

function person(value) {
  const text = clean(value);
  if (!text) return null;
  const bracketed = text.match(/^([^()]+)\(([^)]+)\)\s*(.*)$/);
  if (bracketed) return { name: clean(bracketed[1]), position: clean(bracketed[2]), comment: clean(bracketed[3]) };
  const split = text.match(/^(.+?)\s+(?:—|–|:)\s+(.+)$/);
  if (split) return { name: clean(split[1]), position: '', comment: clean(split[2]) };
  return { name: text, position: '', comment: '' };
}

function mapDictionary(settings, key, raw, options) {
  const text = clean(raw);
  if (!text) return '';
  const override = options.dictionaryMappings?.[dictionaryKey(key, text)];
  if (override !== undefined) return clean(override);
  const values = dictionary(settings, key);
  const found = values.find((entry) => norm(typeof entry === 'string' ? entry : entry.value) === norm(text));
  if (found) return typeof found === 'string' ? found : found.value;
  const aliases = {
    dealStatuses: { завершено: 'Завершена', активная: 'Активно', активный: 'Активно' },
    probabilityCategories: { высокая: 'Высокая', средняя: 'Средняя', низкая: 'Низкая' },
    dealOutcomes: { won: 'Выиграна', выиграно: 'Выиграна', lost: 'Проиграна', проиграно: 'Проиграна' },
  };
  return aliases[key]?.[norm(text)] || text;
}

function stageValue(raw, stages, options) {
  const text = clean(raw);
  if (!text) return '';
  const override = options.dictionaryMappings?.[dictionaryKey('stage', text)];
  if (override !== undefined) return clean(override);
  return stages.find((s) => norm(s.id) === norm(text) || norm(s.label) === norm(text)
    || norm(text).startsWith(norm(s.id)))?.id || '';
}

function outcomeStage(raw, options) {
  const mapped = mapDictionary({}, 'dealOutcomes', raw, options);
  if (!mapped) return '';
  if (norm(mapped) === norm('Выиграна')) return 'won';
  return 'lost';
}

function qualificationCode(key, value) {
  const v = norm(value);
  const maps = {
    clientInvestment: { ничего: 'none', времякоманды: 'time', времявремени: 'time', данныеидоступы: 'data', стендилисреда: 'environment', оплатилпилот: 'paid-pilot' },
    budget: { утвержден: 'approved', заявлен: 'declared', нет: 'none' },
    purchaseType: { ещенезнают: 'unknown', прямая: 'direct', прямаяпокупка: 'direct', тендер: 'tender', конкурс: 'competition', черезпартнера: 'internal', рамочный: 'internal' },
  };
  return maps[key]?.[v] || '';
}

function confidenceValue(raw) {
  if (!has(raw)) return undefined;
  const value = typeof raw === 'number' ? raw : parseMoney(raw);
  if (!Number.isFinite(value)) return undefined;
  return Math.min(1, Math.max(0, value > 1 ? value / 100 : value));
}

function mergeRole(a, b) {
  return [...new Set([...clean(a).split(/,\s*/), ...clean(b).split(/,\s*/)].filter(Boolean))].join(', ');
}

/**
 * Build a complete, deterministic import plan against a snapshot of the store.
 * Nothing is written here; invalid rows roll back all their related entities.
 */
export function buildPipelineImport(input, context, options = {}) {
  const rows = list(input?.rows);
  const headers = rows[0] || [];
  const mapping = options.mapping || autoPipelineMapping(headers);
  const moneyColumns = paymentColumns(headers);
  const source = clean(options.source) || PIPELINE_IMPORT_SOURCE;
  const mode = ['create', 'update', 'both'].includes(options.mode) ? options.mode : 'both';
  const clearBlanks = options.clearBlanks === true;
  const leadAction = options.leadAction === 'lead' ? 'lead' : 'skip';
  const now = Date.now();
  const stages = list(context.stages).length ? context.stages : DEAL_STAGES;
  const collections = {
    companies: clone(list(context.companies)), contacts: clone(list(context.contacts)),
    deals: clone(list(context.deals)), leads: clone(list(context.leads)),
    employees: clone(list(context.employees)), payments: clone(list(context.payments)),
    companyTeam: clone(list(context.companyTeam)), salesTeam: clone(list(context.salesTeam)),
    dealStageHistory: clone(list(context.dealStageHistory)), leadStageHistory: clone(list(context.leadStageHistory)),
    activities: clone(list(context.activities)),
  };
  const created = { companies: new Set(), contacts: new Set(), deals: new Set(), leads: new Set(), payments: new Set(), activities: new Set() };
  const updated = { companies: new Set(), contacts: new Set(), deals: new Set(), leads: new Set(), payments: new Set(), activities: new Set() };
  const resultRows = [];
  const seenExternal = new Map();
  rows.slice(1).forEach((row, index) => {
    if (!list(row).some(has)) return;
    const externalId = clean(row[mapping.externalId]);
    if (externalId) {
      if (!seenExternal.has(externalId)) seenExternal.set(externalId, []);
      seenExternal.get(externalId).push(index + 2);
    }
  });

  const error = (row, message, extra = {}) => row.errors.push({ message, ...extra });
  const warning = (row, message) => row.warnings.push(message);
  const value = (cells, key) => mapping[key] >= 0 ? cells[mapping[key]] : '';
  const mark = (kind, record, before = null) => {
    if (before) {
      if (JSON.stringify(before) !== JSON.stringify(record)) updated[kind].add(record.id);
    } else created[kind].add(record.id);
  };
  const assign = (target, patch) => {
    for (const [key, next] of Object.entries(patch)) {
      if (next === undefined) continue;
      if (!clearBlanks && (next === '' || next === null)) continue;
      target[key] = next;
    }
  };

  function resolveCompany(row, rawName, rawInn, role, field) {
    const name = clean(rawName);
    const inn = clean(rawInn);
    if (!name && !inn) return null;
    const key = choiceKey(row.rowNumber, field);
    const selected = options.companyChoices?.[key];
    const selectedCompany = selected ? collections.companies.find((c) => c.id === selected) : null;
    const byInn = inn ? collections.companies.filter((c) => clean(c.inn) === inn) : [];
    const byName = name ? collections.companies.filter((c) => norm(c.name) === norm(name)) : [];
    const conflict = (message, candidates) => error(row, message, {
      code: 'COMPANY_CONFLICT', choiceKey: key, field,
      candidates: [...new Map(candidates.map((c) => [c.id, c])).values()].map((c) => ({ id: c.id, name: c.name, inn: c.inn || '' })),
    });
    if (!selectedCompany && (byInn.length > 1 || byName.length > 1)) {
      conflict('Найдено несколько подходящих контрагентов — выберите нужного', [...byInn, ...byName]);
      return null;
    }
    if (!selectedCompany && byInn.length && byName.length && byInn[0].id !== byName[0].id) {
      conflict('Название и ИНН указывают на разных контрагентов', [...byInn, ...byName]);
      return null;
    }
    if (!selectedCompany && !byInn.length && inn && byName[0]?.inn && clean(byName[0].inn) !== inn) {
      conflict('У компании с таким названием уже указан другой ИНН', byName);
      return null;
    }
    let company = selectedCompany || byInn[0] || byName[0];
    if (company) {
      const before = clone(company);
      if (inn && !company.inn) company.inn = inn;
      if (role && !company.role) company.role = role;
      if (name && !company.name) company.name = name;
      if (JSON.stringify(before) !== JSON.stringify(company)) {
        company.updatedAt = now;
        mark('companies', company, before);
      }
      return company;
    }
    company = { id: uid(), name: name || `ИНН ${inn}`, inn, role, industry: '', website: '', size: '', notes: '',
      parentCompanyId: null, employeeId: context.currentEmployeeId || null, primaryContactId: null,
      tags: [], custom: {}, createdAt: now, updatedAt: now };
    collections.companies.push(company);
    mark('companies', company);
    return company;
  }

  function resolveContact(row, raw, company, role) {
    const parsed = person(raw);
    if (!parsed?.name) return null;
    const companyId = company?.id || null;
    const matches = collections.contacts.filter((c) => norm(c.name) === norm(parsed.name) && (c.companyId || null) === companyId);
    if (matches.length > 1) {
      error(row, `Найдено несколько контактов «${parsed.name}» у этого контрагента`);
      return null;
    }
    let contact = matches[0];
    if (contact) {
      const before = clone(contact);
      if (parsed.position && !contact.title) contact.title = parsed.position;
      if (JSON.stringify(before) !== JSON.stringify(contact)) {
        contact.updatedAt = now;
        mark('contacts', contact, before);
      }
    } else {
      contact = { id: uid(), name: parsed.name, title: parsed.position, email: '', phone: '', companyId,
        employeeId: context.currentEmployeeId || null, source: '', status: 'lead', notes: '', tags: [], custom: {},
        createdAt: now, updatedAt: now };
      collections.contacts.push(contact);
      mark('contacts', contact);
    }
    return { contact, role, position: parsed.position, comment: parsed.comment };
  }

  function resolveEmployee(row, raw, field) {
    const name = clean(raw);
    if (!name) return null;
    const override = options.employeeMappings?.[norm(name)];
    if (override === 'skip') {
      warning(row, `${field}: «${name}» пропущен по выбору пользователя`);
      return null;
    }
    if (override) {
      const employee = collections.employees.find((e) => e.id === override);
      if (employee) return employee;
    }
    const matches = collections.employees.filter((e) => norm(e.name) === norm(name) || norm(e.username) === norm(name));
    if (matches.length !== 1) {
      error(row, `${field}: выберите сотрудника CRM для «${name}»`, {
        code: 'EMPLOYEE_CONFLICT', employeeKey: norm(name), field, raw,
        candidates: matches.map((e) => ({ id: e.id, name: e.name })),
      });
      return null;
    }
    return matches[0];
  }

  function linkCompanyTeam(entry, fallbackCompanyId = null) {
    if (!entry?.contact) return;
    const id = entry.contact.id;
    const companyId = entry.contact.companyId || fallbackCompanyId;
    if (!companyId) return;
    let team = collections.companyTeam.find((r) => r.companyId === companyId && r.contactId === id);
    if (!team) {
      team = { id: uid(), companyId, contactId: id, role: '', influence: '', comment: '', createdAt: now };
      collections.companyTeam.push(team);
    }
    team.role = mergeRole(team.role, entry.role);
    if (entry.comment && !team.comment.includes(entry.comment)) team.comment = [team.comment, entry.comment].filter(Boolean).join('\n');
  }

  function linkParticipant(deal, entry) {
    if (!entry?.contact) return;
    const id = entry.contact.id;
    let participant = deal.contacts.find((p) => p.contactId === id);
    if (!participant) {
      participant = { contactId: id, role: '', influence: '', position: '' };
      deal.contacts.push(participant);
    }
    participant.role = mergeRole(participant.role, entry.role);
    if (entry.position && !participant.position) participant.position = entry.position;
    linkCompanyTeam(entry, deal.companyId);
  }

  function linkPartnerSales(deal, entry) {
    if (!entry?.contact) return;
    linkCompanyTeam(entry, deal.companyId);
    let member = collections.salesTeam.find((r) => r.dealId === deal.id && r.contactId === entry.contact.id);
    if (!member) {
      member = { id: uid(), dealId: deal.id, employeeId: null, contactId: entry.contact.id, role: '', primary: false, createdAt: now };
      collections.salesTeam.push(member);
    }
    member.role = mergeRole(member.role, entry.role);
  }

  function linkSales(deal, employee, role, primary = false) {
    if (!employee) return;
    let member = collections.salesTeam.find((r) => r.dealId === deal.id && r.employeeId === employee.id);
    if (!member) {
      member = { id: uid(), dealId: deal.id, employeeId: employee.id, contactId: null, role: '', primary: false, createdAt: now };
      collections.salesTeam.push(member);
    }
    member.role = mergeRole(member.role, role);
    if (primary) {
      for (const row of collections.salesTeam.filter((r) => r.dealId === deal.id)) row.primary = false;
      member.primary = true;
      deal.employeeId = employee.id;
    }
  }

  function upsertActivity(deal, row, events, startDate, updatedDate) {
    if (!has(events)) return;
    const externalKey = `${source}:${row.externalId}:events`;
    let activity = collections.activities.find((a) => a.importSource === source && a.externalKey === externalKey);
    const before = activity ? clone(activity) : null;
    if (!activity) {
      activity = { id: uid(), createdAt: now, operationId: `import-${uid()}` };
      collections.activities.push(activity);
    }
    Object.assign(activity, {
      importSource: source, externalKey, type: 'note', date: updatedDate || startDate || todayISO(),
      eventAt: activity.eventAt || now, summary: 'История из исходного пайплайна', notes: clean(events), dealId: deal.id,
      companyId: deal.companyId, contactId: deal.contactId, employeeId: deal.employeeId || context.currentEmployeeId || null,
      appendOnly: true, stage: deal.stage, previousStage: deal.stage, newStage: deal.stage,
    });
    mark('activities', activity, before);
  }

  for (let index = 1; index < rows.length; index++) {
    const cells = list(rows[index]);
    if (!cells.some(has)) continue;
    const rowNumber = index + 1;
    const externalId = clean(value(cells, 'externalId'));
    const row = { rowNumber, externalId, action: 'skip', errors: [], warnings: [], payments: [],
      sourceAmountMillions: 0, sourceAmountRubles: 0, contactsCount: 0, paymentsCount: 0 };
    resultRows.push(row);
    if (!externalId) { error(row, 'Отсутствует внешний ID строки'); continue; }
    row.externalId = externalId;
    const duplicateRows = seenExternal.get(externalId) || [];
    if (duplicateRows.length > 1) {
      error(row, `Внешний ID повторяется в строках ${duplicateRows.join(', ')}`);
      continue;
    }
    const rawStage = value(cells, 'stage');
    const isLead = /^s0(?:\D|$)/i.test(clean(rawStage)) || norm(rawStage) === 'лид';
    if (isLead && leadAction === 'skip') {
      row.skipReason = 'S0 «Лид» исключён настройкой импорта';
      continue;
    }
    const entity = isLead ? 'leads' : 'deals';
    const existing = collections[entity].find((d) => d.importSource === source && clean(d.externalId) === externalId);
    if (existing && mode === 'create') { row.skipReason = 'Запись уже существует; выбран режим «Создать новые»'; continue; }
    if (!existing && mode === 'update') { row.skipReason = 'Новая запись; выбран режим «Обновить существующие»'; continue; }
    row.action = existing ? 'update' : 'create';
    row.entity = entity;

    const collectionKeys = Object.keys(collections);
    const snapshot = Object.fromEntries(collectionKeys.map((key) => [key, clone(collections[key])]));
    const createdSnapshot = Object.fromEntries(Object.entries(created).map(([key, set]) => [key, new Set(set)]));
    const updatedSnapshot = Object.fromEntries(Object.entries(updated).map(([key, set]) => [key, new Set(set)]));

    const company = resolveCompany(row, value(cells, 'company'), value(cells, 'inn'), 'Клиент', 'company');
    const partners = ['salesPartner', 'salesPartner2', 'techPartner'].flatMap((field) =>
      splitValues(value(cells, field)).map((raw) => resolveCompany(
        row, raw.split('|')[0], '', 'Партнёр-интегратор', field,
      ))).filter(Boolean);
    const competitors = splitValues(value(cells, 'competitors')).map((name) =>
      resolveCompany(row, name, '', 'Конкурент', `competitors:${norm(name)}`)).filter(Boolean);
    const seller1 = resolveEmployee(row, value(cells, 'seller1'), 'Продавец 1');
    const seller2 = resolveEmployee(row, value(cells, 'seller2'), 'Продавец 2');

    const participants = [];
    const partnerParticipants = [];
    for (const raw of splitValues(value(cells, 'clientTeam'))) {
      const entry = resolveContact(row, raw, company, 'Команда клиента');
      if (entry) participants.push(entry);
    }
    for (const [field, role] of [['economicBuyer', 'Экономический покупатель'], ['champion', 'Чемпион']]) {
      const entry = resolveContact(row, value(cells, field), company, role);
      if (entry) participants.push(entry);
    }
    // Partner representatives can be supplied explicitly as "Организация | ФИО (должность)".
    for (const field of ['salesPartner', 'salesPartner2', 'techPartner']) {
      for (const raw of splitValues(value(cells, field)).filter((v) => v.includes('|'))) {
        const [companyName, personName] = raw.split('|').map((v) => clean(v));
        const partner = collections.companies.find((c) => norm(c.name) === norm(companyName));
        const entry = resolveContact(row, personName, partner, field === 'techPartner' ? 'Технический партнёр' : 'Sales-партнёр');
        if (entry) partnerParticipants.push(entry);
      }
    }

    const product = mapDictionary(context.settings, 'products', value(cells, 'product'), options);
    let subproduct = mapDictionary(context.settings, 'subproducts', value(cells, 'subproduct'), options);
    const subproductDef = dictionary(context.settings, 'subproducts').find((v) => typeof v === 'object' && norm(v.value) === norm(subproduct));
    if (subproductDef?.parent && product && norm(subproductDef.parent) !== norm(product)) {
      error(row, `Подпродукт «${subproduct}» относится к продукту «${subproductDef.parent}», а не «${product}»`);
    }
    if (!product && subproductDef?.parent) row.resolvedProduct = subproductDef.parent;
    const resolvedProduct = product || row.resolvedProduct || '';
    const topic = clean(value(cells, 'topic'));
    const fallbackName = [company?.name, resolvedProduct, subproduct].filter(Boolean).join(' · ');
    const name = composeDealName({ companyName: company?.name, product: resolvedProduct, subproduct, topic }, fallbackName);
    if (!name) error(row, 'Нужны тема, компания или продукт для формирования названия');
    row.name = name;
    row.companyName = company?.name || '';

    const stage = stageValue(rawStage, stages, options);
    const outcome = outcomeStage(value(cells, 'outcome'), options);
    const status = mapDictionary(context.settings, 'dealStatuses', value(cells, 'status'), options);
    if (!isLead && has(rawStage) && !stage) error(row, `Неизвестная стадия «${clean(rawStage)}»`);
    if (!isLead && outcome && stage && !isFinalStage(stage)) error(row, 'Непустой исход противоречит открытой стадии');
    if (!isLead && outcome && stage && isFinalStage(stage) && outcome !== stage) error(row, 'Исход противоречит финальной стадии');
    if (!isLead && norm(status) === norm('Завершена') && !outcome && stage && !isFinalStage(stage)) {
      error(row, 'Статус «Завершена» противоречит открытой стадии');
    }
    const finalStage = outcome || stage;

    const paymentTypeMap = { ...PAYMENT_TYPE_DEFAULTS, ...(options.paymentTypeMappings || {}) };
    for (const column of moneyColumns) {
      const raw = cells[column.index];
      const parsed = moneyCell(raw);
      if (parsed.empty) continue;
      if (parsed.error) { error(row, `${column.header}: ${parsed.error}`); continue; }
      const type = paymentTypeMap[column.letter];
      if (!type) { error(row, `Не сопоставлен тип платежа «${column.letter}»`); continue; }
      row.sourceAmountMillions += parsed.millions;
      row.sourceAmountRubles += parsed.amount;
      row.payments.push({ ...column, type, ...parsed });
    }

    const startDate = iso(value(cells, 'startDate'));
    const updatedDate = iso(value(cells, 'updated'));
    const closedOn = iso(value(cells, 'closedOn')) || existing?.closedOn || '';
    const closeReason = mapDictionary(context.settings, 'dealCloseReasons', value(cells, 'closeReason'), options);
    const winnerText = clean(value(cells, 'winner'));
    let winnerCompany = null;
    if (finalStage === 'lost' && winnerText && ![WINNER_UNKNOWN, WINNER_NONE].includes(winnerText)) {
      winnerCompany = resolveCompany(row, winnerText, '', 'Конкурент', 'winner');
    }
    if (isFinalStage(finalStage)) {
      if (!closedOn) error(row, 'Для закрытой сделки нужна фактическая дата закрытия');
      if (finalStage === 'lost' && !closeReason) error(row, 'При проигрыше укажите причину');
      if (finalStage === 'lost' && !winnerText) error(row, 'При проигрыше укажите, кто выиграл');
    }

    const risksRaw = value(cells, 'risks');
    if (has(risksRaw) && /^#/.test(clean(risksRaw))) warning(row, 'Риски не импортированы: в исходной ячейке ошибка формулы');

    if (!row.errors.length) {
      let record = existing;
      const before = record ? clone(record) : null;
      if (!record) {
        record = { id: uid(), createdAt: startDate ? Date.parse(`${startDate}T12:00:00Z`) : now };
        collections[entity].push(record);
      }
      row.id = record.id;
      const common = {
        importSource: source, externalId, name, topic, companyId: company?.id || null,
        partnerId: partners[0]?.id || null,
        partnerIds: partners.length ? [...new Set(partners.map((p) => p.id))] : (clearBlanks ? [] : undefined),
        product: resolvedProduct, subproduct, source: mapDictionary(context.settings, isLead ? 'leadSources' : 'dealSources', value(cells, 'source'), options),
        channel: isLead ? clean(value(cells, 'channel')) : mapDictionary(context.settings, 'dealChannels', value(cells, 'channel'), options),
        employeeId: seller1?.id || record.employeeId || context.currentEmployeeId || null,
        crmPresence: clean(value(cells, 'crmPresence')),
        updatedAt: updatedDate ? Date.parse(`${updatedDate}T12:00:00Z`) : (existing ? record.updatedAt : now),
      };
      if (isLead) {
        assign(record, { ...common, status: mapDictionary(context.settings, 'leadStatuses', value(cells, 'status'), options) || record.status || 'В работе',
          stage: 'l2', description: clean(value(cells, 'events')), closeReason,
          preliminaryBudget: undefined, contactId: participants[0]?.contact.id || record.contactId || null,
          companyName: company?.name || '', inn: company?.inn || '' });
        if (!record.createdAt) record.createdAt = now;
        for (const entry of [...participants, ...partnerParticipants]) linkCompanyTeam(entry, company?.id);
      } else {
        const category = title(mapDictionary(context.settings, 'probabilityCategories', value(cells, 'probabilityCategory'), options));
        const confidence = confidenceValue(value(cells, 'probabilityPercent'));
        const investment = mapDictionary(context.settings, 'clientInvestments', value(cells, 'clientInvestment'), options);
        const budget = mapDictionary(context.settings, 'budgets', value(cells, 'budget'), options);
        const purchase = mapDictionary(context.settings, 'purchaseTypes', value(cells, 'purchaseType'), options);
        const nextStepDate = iso(value(cells, 'nextStepDate'));
        const qualification = { ...(record.qualification || {}) };
        assign(qualification, {
          clientTeam: clean(value(cells, 'clientTeam')), economicBuyer: clean(value(cells, 'economicBuyer')),
          champion: clean(value(cells, 'champion')), externalDeadline: clean(value(cells, 'externalDeadline')),
          clientInvestment: qualificationCode('clientInvestment', investment), budget: qualificationCode('budget', budget),
          purchaseType: qualificationCode('purchaseType', purchase), competitors: clean(value(cells, 'competitors')),
          nextStepDate, managerConfidence: { Высокая: 'high', Средняя: 'medium', Низкая: 'low' }[category] || '',
        });
        assign(record, { ...common, stage: finalStage || record.stage || 's1', status: status || record.status || 'Новая', probabilityCategory: category,
          confidence: confidence === undefined ? record.confidence : confidence,
          userCount: has(value(cells, 'userCount')) ? Math.max(0, Math.floor(parseMoney(value(cells, 'userCount')))) : undefined,
          contractPeriod: clean(value(cells, 'contractPeriod')), clientEvent: clean(value(cells, 'externalDeadline')),
          clientInvestment: investment, budget, purchaseType: purchase,
          competitorIds: has(value(cells, 'competitors')) ? competitors.map((c) => c.id) : (clearBlanks ? [] : undefined),
          risks: /^#/.test(clean(risksRaw)) ? undefined : clean(risksRaw), nextStepDate, qualification,
          closeReason, closedOn, winner: winnerCompany ? '' : winnerText, winnerCompanyId: winnerCompany?.id || null,
          contacts: clone(record.contacts || []), amountMode: row.payments.length ? 'payments' : (record.amountMode || 'payments'),
        });
        if (!record.contacts) record.contacts = [];
        for (const entry of participants) linkParticipant(record, entry);
        for (const entry of partnerParticipants) linkPartnerSales(record, entry);
        if (!record.contactId && participants[0]) record.contactId = participants[0].contact.id;
        if (record.contacts.length > MAX_DEAL_CONTACTS) error(row, `В сделке больше ${MAX_DEAL_CONTACTS} участников; уточните команду вручную`);
        record.economicBuyerContactId = participants.find((p) => p.role === 'Экономический покупатель')?.contact.id || record.economicBuyerContactId || null;
        record.championContactId = participants.find((p) => p.role === 'Чемпион')?.contact.id || record.championContactId || null;
        linkSales(record, seller1, 'Ответственный', true);
        linkSales(record, seller2, 'Продавец 2', false);
        if (!existing && !seller1 && context.currentEmployeeId) {
          const current = collections.employees.find((e) => e.id === context.currentEmployeeId);
          linkSales(record, current, 'Ответственный', true);
        }
        if (isFinalStage(record.stage)) {
          try {
            Object.assign(record, validateClosure(record, { ...record, closedOn: closedOn || todayISO() }, collections.companies));
            record.closedAt ||= now;
            record.confidence = null;
          } catch (err) { error(row, err.message); }
        }
      }
      row.contactsCount = participants.length + partnerParticipants.length;
      row.paymentsCount = row.payments.length;

      if (!row.errors.length && !isLead) {
        for (const payment of row.payments) {
          const externalKey = `${source}:${externalId}:payment:${payment.fiscalYear}:${payment.quarter || 'Y'}:${payment.letter}`;
          let stored = collections.payments.find((p) => p.importSource === source && p.externalKey === externalKey);
          const paymentBefore = stored ? clone(stored) : null;
          if (!stored) {
            stored = { id: uid(), createdAt: now };
            collections.payments.push(stored);
          }
          Object.assign(stored, normalizePayment({ ...stored, importSource: source, externalKey,
            dealId: record.id, fiscalYear: payment.fiscalYear, quarter: payment.quarter,
            amount: payment.amount, type: payment.type, status: stored.status || 'Прогноз',
            paymentDate: stored.paymentDate || '', actDate: stored.actDate || '' }));
          mark('payments', stored, paymentBefore);
        }
        upsertActivity(record, row, value(cells, 'events'), startDate, updatedDate);
      }
      if (!row.errors.length) {
        if (before && !updatedDate && JSON.stringify(before) !== JSON.stringify(record)) record.updatedAt = now;
        if (!before) {
          if (isLead) {
            record.createdAt ||= now;
            collections.leadStageHistory.push(newStageEntry('leadId', record.id, '', record.stage, record.createdAt));
          } else {
            record.stageHistory = [{ stage: record.stage, at: record.createdAt }];
            collections.dealStageHistory.push(newStageEntry('dealId', record.id, '', record.stage, record.createdAt));
          }
        } else if (before.stage !== record.stage) {
          if (isLead) {
            collections.leadStageHistory.push(newStageEntry('leadId', record.id, before.stage, record.stage, now));
          } else {
            record.stageHistory = [...list(record.stageHistory), { stage: record.stage, at: now }];
            collections.dealStageHistory.push(newStageEntry('dealId', record.id, before.stage, record.stage, now));
          }
        }
        mark(entity, record, before);
      }
    }

    if (row.errors.length) {
      for (const key of collectionKeys) collections[key] = snapshot[key];
      for (const key of Object.keys(created)) {
        created[key] = createdSnapshot[key];
        updated[key] = updatedSnapshot[key];
      }
      row.action = 'error';
    } else if (row.action !== 'skip') {
      row.stage = isLead ? 'l2' : finalStage;
      row.status = isLead ? 'Лид' : status;
    }
  }

  collections.salesTeam = normalizeSalesTeam(collections.salesTeam);
  const summary = {
    total: resultRows.length,
    ready: resultRows.filter((r) => ['create', 'update'].includes(r.action)).length,
    created: resultRows.filter((r) => r.action === 'create' && r.entity === 'deals').length,
    updated: resultRows.filter((r) => r.action === 'update' && r.entity === 'deals').length,
    leadsCreated: resultRows.filter((r) => r.action === 'create' && r.entity === 'leads').length,
    leadsUpdated: resultRows.filter((r) => r.action === 'update' && r.entity === 'leads').length,
    skipped: resultRows.filter((r) => r.action === 'skip').length,
    errors: resultRows.filter((r) => r.action === 'error').length,
    companiesCreated: created.companies.size, companiesUpdated: updated.companies.size,
    contactsCreated: created.contacts.size, contactsUpdated: updated.contacts.size,
    paymentsCreated: created.payments.size, paymentsUpdated: updated.payments.size,
    activitiesCreated: created.activities.size, activitiesUpdated: updated.activities.size,
    amountMillions: resultRows.filter((r) => ['create', 'update'].includes(r.action)).reduce((sum, r) => sum + r.sourceAmountMillions, 0),
    amountRubles: resultRows.filter((r) => ['create', 'update'].includes(r.action)).reduce((sum, r) => sum + r.sourceAmountRubles, 0),
  };
  return { kind: PIPELINE_IMPORT_KIND, source, mode, clearBlanks, operationId: options.operationId || uid(),
    headers, mapping, moneyColumns, rows: resultRows, collections, summary };
}
