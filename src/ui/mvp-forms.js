/** MVP v2.1 entity forms. All monetary deal totals live in the payment register. */
import { el } from './dom.js';
import { openModal } from './modal.js';
import { toast } from './toast.js';
import { store } from '../lib/store.js';
import { dictionaryOptions, productForSubproduct, fiscalYearAt, fiscalQuarterAt } from '../lib/spec.js';
import { composeDealName } from '../lib/mvp.js';
import { todayISO } from '../lib/util.js';
import { isFinalStage } from '../lib/deal-workflow.js';
import { openDealEventForm } from './deal-forms.js';
import {
  ensureWritable, field, textInput, makeSelect, searchSelect, withCurrent, textArea, submitRow, wireForm,
} from './forms.js';

const byName = (rows) => [...rows].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
const recordOptions = (rows, empty = 'Не выбрано') => [
  { value: '', label: empty }, ...byName(rows).map((r) => ({ value: r.id, label: r.name })),
];
const companiesWithRole = (role, currentIds = []) => store.companies.filter((c) => c.role === role || currentIds.includes(c.id));
const dictOptions = (key, current = '', parent = null, empty = 'Не указано') =>
  withCurrent(dictionaryOptions(store.settings, key, { parent, empty }), current);
const val = (input) => input.value || null;
const num = (input) => Math.max(0, Number(input.value) || 0);

function openEntityModal(title, form, wide = true) {
  const modal = openModal({ title, content: form, wide });
  return modal;
}

function saveWithFeedback(form, save) {
  wireForm(form, async () => {
    const result = await save();
    toast('Сохранено', { icon: 'check' });
    return result;
  });
}

export function openCompanyForm(company = null, { presets = {}, onSaved = null } = {}) {
  if (!ensureWritable()) return;
  const data = { ...presets, ...company };
  const name = textInput({ value: data.name || '', required: true, maxlength: 200 });
  const inn = textInput({ value: data.inn || '', inputmode: 'numeric', maxlength: 12, pattern: '[0-9]{10}|[0-9]{12}', placeholder: '10 или 12 цифр' });
  const role = makeSelect(dictOptions('companyRoles', data.role), data.role || '');
  const parent = searchSelect(recordOptions(store.companies.filter((c) => c.id !== data.id), 'Нет головной структуры'), data.parentCompanyId || '');
  const industry = textInput({ value: data.industry || '', maxlength: 120 });
  const website = textInput({ value: data.website || '', maxlength: 200 });
  const owner = makeSelect(recordOptions(store.activeEmployees([data.employeeId]), 'Не назначен'), data.employeeId || (store.currentEmployee()?.active !== false ? store.currentEmployee()?.id : '') || '');
  const primaryContact = makeSelect(recordOptions(store.contacts.filter((contact) => contact.companyId === data.id || contact.id === data.primaryContactId), 'Не выбран'), data.primaryContactId || '');
  const notes = textArea({ value: data.notes || '' });
  const form = el('form.form', {},
    field('Название', name),
    el('div.form-grid', {}, field('ИНН', inn), field('Роль контрагента', role.wrap)),
    field('Головная структура', parent.wrap),
    el('div.form-grid', {}, field('Отрасль', industry), field('Сайт', website)),
    el('div.form-grid', {}, field('Ответственный', owner.wrap), field('Основной контакт', primaryContact.wrap)),
    field('Комментарий', notes),
    submitRow(company ? 'Сохранить' : 'Добавить контрагента'));
  const modal = openEntityModal(company ? 'Контрагент' : 'Новый контрагент', form, false);
  saveWithFeedback(form, async () => {
    const data = { name: name.value.trim(), inn: inn.value.trim(), role: role.select.value,
      parentCompanyId: val(parent.select), industry: industry.value.trim(), website: website.value.trim(), notes: notes.value,
      employeeId: val(owner.select), primaryContactId: val(primaryContact.select) };
    const saved = company ? await store.updateCompany(company.id, data) : await store.addCompany(data);
    modal.close(); onSaved?.(saved); return saved;
  });
}

export function openContactForm(contact = null, { presets = {}, onSaved = null, compact = false } = {}) {
  if (!ensureWritable()) return;
  const data = { ...presets, ...contact };
  const name = textInput({ value: data.name || '', required: true, maxlength: 160 });
  const title = textInput({ value: data.title || '', maxlength: 160 });
  const phone = textInput({ value: data.phone || '', type: 'tel' });
  const email = textInput({ value: data.email || '', type: 'email' });
  const company = searchSelect(recordOptions(store.companies, 'Без контрагента'), data.companyId || '');
  const owner = makeSelect(recordOptions(store.activeEmployees([data.employeeId]), 'Не назначен'), data.employeeId || (store.currentEmployee()?.active !== false ? store.currentEmployee()?.id : '') || '');
  const notes = textArea({ value: data.notes || '' });
  const form = el('form.form', {}, field('ФИО', name), compact ? null : field('Должность', title),
    el('div.form-grid', {}, field('Телефон', phone), field('Email', email)),
    field('Контрагент', company.wrap), compact ? null : field('Ответственный', owner.wrap), compact ? null : field('Комментарий', notes), submitRow(contact ? 'Сохранить' : 'Добавить контакт'));
  const modal = openEntityModal(contact ? 'Контакт' : 'Новый контакт', form, false);
  saveWithFeedback(form, async () => {
    const payload = { name: name.value.trim(), title: title.value.trim(), phone: phone.value.trim(),
      email: email.value.trim(), companyId: val(company.select), employeeId: val(owner.select), notes: notes.value };
    const saved = contact ? await store.updateContact(contact.id, payload) : await store.addContact(payload);
    modal.close(); onSaved?.(saved); return saved;
  });
}

export function openEmployeeForm(employee = null, { presets = {}, onSaved = null } = {}) {
  if (!ensureWritable()) return;
  const data = { ...presets, ...employee };
  const name = textInput({ value: data.name || '', required: true, maxlength: 160 });
  const role = makeSelect(dictOptions('employeeRoles', data.role), data.role || '');
  const username = textInput({ value: data.username || '', placeholder: 'Логин в CRM (необязательно)' });
  const notes = textArea({ value: data.notes || '' });
  const form = el('form.form', {}, field('ФИО', name), field('Роль сотрудника', role.wrap),
    field('Системный пользователь', username, { hint: 'Связь нужна только для назначения задач текущему пользователю по умолчанию.' }),
    field('Комментарий', notes), submitRow(employee ? 'Сохранить' : 'Добавить сотрудника'));
  const modal = openEntityModal(employee ? 'Сотрудник' : 'Новый сотрудник', form, false);
  saveWithFeedback(form, async () => {
    const payload = { name: name.value.trim(), role: role.select.value, username: username.value.trim(), notes: notes.value, active: data.active !== false };
    const saved = employee ? await store.updateEmployee(employee.id, payload) : await store.addEmployee(payload);
    modal.close(); onSaved?.(saved); return saved;
  });
}

function productFields(record = {}) {
  const product = makeSelect(dictOptions('products', record.product), record.product || '');
  const subproduct = makeSelect(dictOptions('subproducts', record.subproduct, record.product || null), record.subproduct || '');
  const refill = () => {
    const current = subproduct.select.value;
    subproduct.select.replaceChildren(...dictOptions('subproducts', current, product.select.value || null)
      .map((o) => el('option', { value: o.value, selected: o.value === current }, o.label)));
    if (productForSubproduct(store.settings, current) !== product.select.value) subproduct.select.value = '';
  };
  product.select.addEventListener('change', refill);
  return { product, subproduct };
}

export function openLeadForm(lead = null, { presets = {}, onSaved = null } = {}) {
  if (!ensureWritable()) return;
  const data = { ...presets, ...lead };
  const name = textInput({ value: data.name || '', maxlength: 240, placeholder: 'Необязательно' });
  const status = makeSelect(dictOptions('leadStatuses', data.status || 'Новый'), data.status || 'Новый');
  if (lead?.status === 'Дисквалифицирован') status.select.disabled = true;
  const stage = makeSelect([
    { value: 'l0', label: 'L0 — Целевой рынок' }, { value: 'l1', label: 'L1 — Целевой контакт' },
    { value: 'l2', label: 'L2 — Лид, проявивший интерес' }, { value: 'l3', label: 'L3 — Квалифицированный лид' },
    { value: 'l4', label: 'L4 — Глубоко проработанный лид' }, { value: 'l5', label: 'L5 — Лид-возможность' },
  ], data.stage || 'l0');
  const source = makeSelect(dictOptions('leadSources', data.source), data.source || '');
  const channel = makeSelect(dictOptions('dealChannels', data.channel), data.channel || '');
  const contact = searchSelect(recordOptions(store.contacts, 'Без контакта'), data.contactId || '');
  const company = searchSelect(recordOptions(store.companies, 'Без контрагента'), data.companyId || '');
  const partner = searchSelect(recordOptions(companiesWithRole('Партнёр-интегратор', [data.partnerId]), 'Без партнёра'), data.partnerId || '');
  const employee = makeSelect(recordOptions(store.activeEmployees([data.employeeId]), 'Не назначен'), data.employeeId || (store.currentEmployee()?.active !== false ? store.currentEmployee()?.id : '') || '');
  const { product, subproduct } = productFields(data);
  const budget = textInput({ value: data.preliminaryBudget || '', type: 'number', min: 0, step: '0.01', inputmode: 'decimal' });
  const reason = makeSelect(dictOptions('leadReasons', data.closeReason), data.closeReason || '');
  const description = textArea({ value: data.description || '', rows: 5 });
  const form = el('form.form', {}, field('Тема (необязательно)', name),
    el('div.form-grid', {}, field('Статус', status.wrap), field('Стадия', stage.wrap)),
    el('div.form-grid', {}, field('Источник', source.wrap), field('Канал', channel.wrap)),
    field('Ответственный сотрудник', employee.wrap),
    el('div.form-grid', {}, field('Контакт', contact.wrap), field('Контрагент', company.wrap)),
    el('div.form-grid', {}, field('Продукт', product.wrap), field('Подпродукт', subproduct.wrap)),
    el('div.form-grid', {}, field('Партнёр', partner.wrap), field('Предварительный бюджет, без НДС', budget)),
    field('Причина закрытия / дисквалификации', reason.wrap),
    field('Описание задачи / комментарий', description), submitRow(lead ? 'Сохранить' : 'Добавить лид'));
  const modal = openEntityModal(lead ? 'Лид' : 'Новый лид', form);
  saveWithFeedback(form, async () => {
    const payload = { name: name.value.trim(), status: status.select.value, stage: stage.select.value,
      source: source.select.value, channel: channel.select.value, contactId: val(contact.select), companyId: val(company.select),
      partnerId: val(partner.select), employeeId: val(employee.select), product: product.select.value,
      subproduct: subproduct.select.value, preliminaryBudget: num(budget), closeReason: reason.select.value,
      description: description.value };
    const saved = lead ? await store.updateLead(lead.id, payload) : await store.addLead(payload);
    modal.close(); onSaved?.(saved); return saved;
  });
}

export function openDealForm(deal = null, { presets = {}, onSaved = null } = {}) {
  if (!ensureWritable()) return;
  const data = { ...presets, ...deal };
  const topic = textInput({ value: data.topic || '', required: !deal, maxlength: 180, placeholder: 'Например, внедрение CRM для отдела продаж' });
  const company = searchSelect(recordOptions(store.companies, 'Выберите контрагента'), data.companyId || '');
  company.input.required = true;
  const contactRows = () => store.contacts.filter((contact) => !company.select.value || contact.companyId === company.select.value || contact.id === data.contactId);
  const contact = searchSelect(recordOptions(contactRows(), 'Без основного контакта'), data.contactId || '');
  const partner = searchSelect(recordOptions(companiesWithRole('Партнёр-интегратор', [data.partnerId]), 'Без партнёра'), data.partnerId || '');
  const { product, subproduct } = productFields(data);
  const terminal = isFinalStage(data.stage);
  const stages = store.stages().filter((stage) => !isFinalStage(stage.id) || stage.id === data.stage)
    .map((stage) => ({ value: stage.id, label: stage.label }));
  const stage = makeSelect(stages, data.stage || store.firstStage(), { disabled: terminal });
  const status = makeSelect(dictOptions('dealStatuses', data.status || 'Новая'), data.status || 'Новая', { disabled: terminal });
  const owner = makeSelect(recordOptions(store.activeEmployees([data.employeeId]), 'Не назначен'), data.employeeId || (store.currentEmployee()?.active !== false ? store.currentEmployee()?.id : '') || '');
  const users = textInput({ value: data.userCount ?? '', type: 'number', min: 0, step: 1 });
  const source = makeSelect(dictOptions('dealSources', data.source), data.source || '');
  const channel = makeSelect(dictOptions('dealChannels', data.channel), data.channel || '');
  const probability = makeSelect(dictOptions('probabilityCategories', data.probabilityCategory), data.probabilityCategory || '');
  const amountMode = makeSelect([{ value: 'manual', label: 'Ручная оценка' }, { value: 'payments', label: 'Сумма платежей' }], data.amountMode || 'manual');
  const manualValue = textInput({ value: data.manualValue ?? '', type: 'number', min: 0, step: '0.01', inputmode: 'decimal' });
  const includeInForecastFY = makeSelect([
    { value: '', label: 'Не выбрано' }, { value: 'yes', label: 'Да' }, { value: 'no', label: 'Нет' },
  ], ['yes', 'no'].includes(data.includeInForecastFY) ? data.includeInForecastFY : '');
  const notes = textArea({ value: data.notes || '', rows: 3 });
  const preview = el('p.deal-name-preview', { 'aria-live': 'polite' });
  const automaticName = () => composeDealName({
    topic: topic.value, companyName: store.companyById(company.select.value)?.name,
    product: product.select.value, subproduct: subproduct.select.value,
  }, data.name || '');
  const syncName = () => preview.replaceChildren(el('span', {}, 'Название сделки'), el('strong', {}, automaticName() || 'Заполните тему и контрагента'));
  company.select.addEventListener('change', () => {
    const selected = store.contactById(contact.select.value);
    if (selected && company.select.value && selected.companyId !== company.select.value) contact.setValue('');
    contact.setOptions(recordOptions(contactRows(), 'Без основного контакта'), contact.select.value);
    syncName();
  });
  topic.addEventListener('input', syncName);
  product.select.addEventListener('change', () => setTimeout(syncName, 0));
  subproduct.select.addEventListener('change', syncName);
  const syncAmount = () => { manualValue.disabled = amountMode.select.value === 'payments'; };
  amountMode.select.addEventListener('change', syncAmount); syncAmount(); syncName();
  const form = el('form.form', {},
    field('Тема', topic),
    el('div.form-grid', {}, field('Контрагент · один договор', company.wrap), field('Основной контакт', contact.wrap)),
    el('div.form-grid', {}, field('Продукт', product.wrap), field('Подпродукт', subproduct.wrap)),
    el('div.form-grid', {}, field('Статус', status.wrap), field('Стадия', stage.wrap)),
    el('div.form-grid', {}, field('Количество пользователей', users), field('Ответственный', owner.wrap)),
    el('div.form-grid', {}, field('Источник', source.wrap), field('Канал', channel.wrap)),
    el('div.form-grid', {}, field('Категория вероятности', probability.wrap), field('Партнёр', partner.wrap)),
    el('div.form-grid', {}, field('Способ оценки', amountMode.wrap), field('Ручная оценка, без НДС', manualValue, { hint: 'Пусто и явный ноль — разные значения.' })),
    field('Включать в прогноз ФГ', includeInForecastFY.wrap),
    preview, field('Комментарий', notes),
    el('p.field-hint', {}, terminal
      ? 'Изменение результата закрытой сделки выполняется в отдельном блоке «Исправить закрытие».'
      : 'Закрытие, конкуренты, следующий шаг, участники и платежи редактируются в карточке сделки.'),
    submitRow(deal ? 'Сохранить' : 'Добавить сделку'));
  const modal = openEntityModal(deal ? 'Сделка · основные параметры' : 'Новая сделка', form, true);
  saveWithFeedback(form, async () => {
    if (!company.select.value) {
      company.input.setCustomValidity('Выберите контрагента из списка'); company.input.reportValidity();
      throw new Error('Контрагент не выбран');
    }
    company.input.setCustomValidity('');
    const contactId = val(contact.select);
    const payload = {
      name: automaticName(), topic: topic.value.trim(), companyId: val(company.select), contactId,
      contacts: contactId ? [{ contactId, role: deal?.contacts?.[0]?.role || '', influence: deal?.contacts?.[0]?.influence || '' }, ...(deal?.contacts || []).slice(1)] : [],
      partnerId: val(partner.select), product: product.select.value, subproduct: subproduct.select.value,
      stage: stage.select.value, status: status.select.value, employeeId: val(owner.select),
      userCount: users.value === '' ? 0 : Math.max(0, Math.floor(Number(users.value) || 0)),
      source: source.select.value, channel: channel.select.value, probabilityCategory: probability.select.value,
      amountMode: amountMode.select.value, includeInForecastFY: includeInForecastFY.select.value,
      manualValue: manualValue.value === '' ? null : Math.max(0, Number(manualValue.value) || 0), notes: notes.value,
    };
    const saved = deal ? await store.updateDeal(deal.id, payload) : await store.addDeal(payload);
    modal.close(); onSaved?.(saved); return saved;
  });
}

export function openPaymentForm(payment = null, { presets = {}, onSaved = null } = {}) {
  if (!ensureWritable()) return;
  const data = { fiscalYear: fiscalYearAt(), quarter: fiscalQuarterAt(), ...presets, ...payment };
  const deal = searchSelect(recordOptions(store.deals, 'Выберите сделку'), data.dealId || '');
  deal.input.required = true;
  const fiscalYear = textInput({ value: data.fiscalYear, type: 'number', min: 2000, max: 2200, required: true });
  const quarter = makeSelect([{ value: '', label: 'Не указан' }, ...['Q1', 'Q2', 'Q3', 'Q4'].map((q) => ({ value: q, label: q }))], data.quarter);
  const amount = textInput({ value: data.amount ?? '', type: 'number', min: 0, step: '0.01', required: true });
  const type = makeSelect(dictOptions('paymentTypes', data.type || 'Лицензия'), data.type || 'Лицензия');
  const status = makeSelect(dictOptions('paymentStatuses', data.status || 'Прогноз'), data.status || 'Прогноз');
  const probability = makeSelect(dictOptions('probabilityCategories', data.probability), data.probability || '');
  const paymentDate = textInput({ value: data.paymentDate || '', type: 'date' });
  const actDate = textInput({ value: data.actDate || '', type: 'date' });
  const form = el('form.form', {}, field('Сделка', deal.wrap),
    el('div.form-grid', {}, field('Финансовый год', fiscalYear, { hint: 'ФГ27 = апрель 2026 — март 2027.' }), field('Квартал ФГ', quarter.wrap)),
    field('Сумма без НДС', amount),
    el('div.form-grid', {}, field('Тип', type.wrap), field('Статус', status.wrap)),
    field('Вероятность', probability.wrap),
    el('div.form-grid', {}, field('Дата оплаты', paymentDate), field('Дата акта', actDate)),
    submitRow(payment ? 'Сохранить платёж' : 'Добавить платёж'));
  const modal = openEntityModal(payment ? 'Платёж' : 'Новый платёж', form, false);
  saveWithFeedback(form, async () => {
    const payload = { dealId: val(deal.select), fiscalYear: Number(fiscalYear.value), quarter: quarter.select.value,
      amount: num(amount), type: type.select.value, status: status.select.value, probability: probability.select.value,
      paymentDate: paymentDate.value, actDate: actDate.value };
    const saved = payment ? await store.updatePayment(payment.id, payload) : await store.addPayment(payload);
    modal.close(); onSaved?.(saved); return saved;
  });
}

export function openActivityForm(activity = null, { presets = {}, onSaved = null } = {}) {
  if (!ensureWritable()) return;
  if (activity?.dealId || activity?.appendOnly) {
    toast('События сделки не редактируются. Добавьте новое уточняющее событие в карточке сделки.', { icon: 'info' });
    return;
  }
  if (!activity && presets.dealId) {
    const linkedDeal = store.dealById(presets.dealId);
    if (linkedDeal) { openDealEventForm(linkedDeal, { onSaved }); return; }
  }
  const data = { ...presets, ...activity };
  const date = textInput({ value: data.date || todayISO(), type: 'date', max: todayISO(), required: true });
  const employee = makeSelect(recordOptions(store.activeEmployees([data.employeeId]), 'Не указан'), data.employeeId || (store.currentEmployee()?.active !== false ? store.currentEmployee()?.id : '') || '');
  const type = makeSelect([
    { value: 'note', label: 'Событие / комментарий' }, { value: 'meeting', label: 'Встреча' },
    { value: 'call', label: 'Звонок' }, { value: 'email', label: 'Письмо' },
  ], data.type || 'note');
  const summary = textInput({ value: data.summary || '', required: true, maxlength: 300 });
  const deal = searchSelect(recordOptions(store.deals, 'Без сделки'), data.dealId || '');
  const lead = searchSelect(recordOptions(store.leads, 'Без лида'), data.leadId || '');
  const contact = searchSelect(recordOptions(store.contacts, 'Без контакта'), data.contactId || '');
  const company = searchSelect(recordOptions(store.companies, 'Без контрагента'), data.companyId || '');
  const notes = textArea({ value: data.notes || '' });
  const form = el('form.form', {},
    el('p.field-hint', {}, 'Здесь фиксируются только свершившиеся события. Планы создаются задачами или следующим шагом сделки.'),
    el('div.form-grid', {}, field('Дата события', date), field('Сотрудник', employee.wrap)),
    field('Тип', type.wrap), field('Событие / комментарий', summary),
    el('div.form-grid', {}, field('Сделка', deal.wrap), field('Лид', lead.wrap)),
    el('div.form-grid', {}, field('Контакт', contact.wrap), field('Контрагент', company.wrap)),
    field('Детали', notes), submitRow(activity ? 'Сохранить событие' : 'Добавить событие'));
  const modal = openEntityModal(activity ? 'Событие' : 'Новое событие', form);
  deal.select.addEventListener('change', () => {
    if (activity || !deal.select.value) return;
    const linkedDeal = store.dealById(deal.select.value);
    if (!linkedDeal) return;
    modal.close();
    openDealEventForm(linkedDeal, { presets: { type: type.select.value, summary: summary.value }, onSaved });
  });
  saveWithFeedback(form, async () => {
    if (date.value > todayISO()) throw new Error('Событие не может быть датировано будущим');
    const payload = { date: date.value, employeeId: val(employee.select), type: type.select.value,
      summary: summary.value.trim(), dealId: val(deal.select), leadId: val(lead.select),
      contactId: val(contact.select), companyId: val(company.select), notes: notes.value };
    const saved = activity ? await store.updateActivity(activity.id, payload) : await store.addActivity(payload);
    modal.close(); onSaved?.(saved); return saved;
  });
}

export function openTaskForm(task = null, { presets = {}, onSaved = null } = {}) {
  if (!ensureWritable()) return;
  const data = { ...presets, ...task };
  const title = textInput({ value: data.title || '', required: true, maxlength: 400 });
  const employee = makeSelect(recordOptions(store.activeEmployees([data.employeeId]), 'Не назначен'), data.employeeId || (store.currentEmployee()?.active !== false ? store.currentEmployee()?.id : '') || '');
  const startDate = textInput({ value: data.startDate || todayISO(), type: 'date', required: true });
  const due = textInput({ value: data.due || todayISO(), type: 'date', required: true });
  const status = makeSelect(dictOptions('taskStatuses', data.status || 'К выполнению', null, null), data.status || 'К выполнению');
  const deal = searchSelect(recordOptions(store.deals, 'Без сделки'), data.dealId || '');
  const lead = searchSelect(recordOptions(store.leads, 'Без лида'), data.leadId || '');
  const contact = searchSelect(recordOptions(store.contacts, 'Без контакта'), data.contactId || '');
  const company = searchSelect(recordOptions(store.companies, 'Без контрагента'), data.companyId || '');
  const form = el('form.form', {}, field('Описание задачи', title),
    field('Ответственный сотрудник', employee.wrap),
    el('div.form-grid', {}, field('Дата начала', startDate), field('Дата окончания', due)),
    field('Статус', status.wrap),
    el('div.form-grid', {}, field('Сделка', deal.wrap), field('Лид', lead.wrap)),
    el('div.form-grid', {}, field('Контакт', contact.wrap), field('Контрагент', company.wrap)),
    submitRow(task ? 'Сохранить задачу' : 'Добавить задачу'));
  const modal = openEntityModal(task ? 'Задача' : 'Новая задача', form);
  saveWithFeedback(form, async () => {
    if (due.value < startDate.value) throw new Error('Дата окончания не может быть раньше даты начала');
    const payload = { title: title.value.trim(), employeeId: val(employee.select), startDate: startDate.value,
      due: due.value, status: status.select.value, done: status.select.value === 'Выполнено',
      dealId: val(deal.select), leadId: val(lead.select), contactId: val(contact.select), companyId: val(company.select) };
    const saved = task ? await store.updateTask(task.id, payload) : await store.addTask(payload);
    modal.close(); onSaved?.(saved); return saved;
  });
}
