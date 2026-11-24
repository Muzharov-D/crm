import { el, clear } from './dom.js';
import { openModal } from './modal.js';
import { toast } from './toast.js';
import { store } from '../lib/store.js';
import { DEAL_STAGES, dictionary } from '../lib/spec.js';
import {
  PIPELINE_FIELDS, PIPELINE_IMPORT_SOURCE, PAYMENT_TYPE_DEFAULTS,
  autoPipelineMapping, buildPipelineImport, paymentColumns, pipelineDictionaryKey,
  pipelineSheetRows, readPipelineWorkbook,
} from '../lib/pipeline-import.js';

const clean = (value) => String(value ?? '').trim();
const number = (value) => Number(value || 0).toLocaleString('ru-RU', { maximumFractionDigits: 6 });
const rubles = (value) => `${Number(value || 0).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ₽`;
const actionLabels = { create: 'Создать', update: 'Обновить', skip: 'Пропустить', error: 'Ошибка' };
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function labeled(label, control, hint = '') {
  return el('label.pipeline-import-control', {}, el('span', {}, label), control,
    hint && el('small.field-hint', {}, hint));
}

function selectControl(options, current, onchange, ariaLabel) {
  return el('select.select', { 'aria-label': ariaLabel, onchange }, options.map((option) =>
    el('option', { value: option.value, selected: option.value === current }, option.label)));
}

function resultLine(label, value, tone = '') {
  return el('div.csv-result-row', {}, el('span.grow', {}, label),
    el('span', { className: `csv-result-value ${tone}` }, String(value)));
}

function rowErrors(rows) {
  return rows.filter((row) => row.errors?.length || row.warnings?.length);
}

/** Full-pipeline XLSX import. All parsing and writing stays inside the CRM. */
export async function openPipelineImport(file) {
  let book;
  try {
    book = await readPipelineWorkbook(file);
  } catch (error) {
    console.error(error);
    toast('Не удалось прочитать XLSX. Выберите корректную книгу Excel.', { icon: 'alert' });
    return null;
  }
  if (!book.SheetNames?.length) {
    toast('В книге нет листов', { icon: 'alert' });
    return null;
  }

  const state = {
    book,
    filename: file.name,
    sheetName: book.SheetNames[0],
    rows: [],
    mapping: {},
    source: PIPELINE_IMPORT_SOURCE,
    mode: 'both',
    leadAction: 'skip',
    clearBlanks: false,
    dictionaryMappings: {},
    paymentTypeMappings: { ...PAYMENT_TYPE_DEFAULTS },
    employeeMappings: {},
    companyChoices: {},
    plan: null,
    step: 'setup',
    busy: false,
  };

  const content = el('div.pipeline-import-wizard');
  const modal = openModal({
    title: 'Импорт полного пайплайна', wide: true, variant: 'pipeline-import', content,
  });

  function loadSheet(sheetName) {
    try {
      const parsed = pipelineSheetRows(book, sheetName);
      state.sheetName = parsed.sheetName;
      state.rows = parsed.rows;
      state.mapping = autoPipelineMapping(parsed.rows[0]);
      state.dictionaryMappings = {};
      state.employeeMappings = {};
      state.companyChoices = {};
      state.plan = null;
      state.step = 'setup';
      render();
    } catch (error) {
      toast(error.message, { icon: 'alert' });
    }
  }

  function context() {
    return {
      settings: store.settings,
      stages: store.stages(),
      companies: store.companies,
      contacts: store.contacts,
      deals: store.deals,
      leads: store.leads,
      employees: store.employees,
      payments: store.payments,
      companyTeam: store.companyTeam,
      salesTeam: store.salesTeam,
      dealStageHistory: store.dealStageHistory,
      leadStageHistory: store.leadStageHistory,
      activities: store.activities,
      currentEmployeeId: store.currentEmployee()?.id || null,
    };
  }

  function importOptions() {
    return {
      mapping: state.mapping,
      source: state.source,
      mode: state.mode,
      leadAction: state.leadAction,
      clearBlanks: state.clearBlanks,
      dictionaryMappings: state.dictionaryMappings,
      paymentTypeMappings: state.paymentTypeMappings,
      employeeMappings: state.employeeMappings,
      companyChoices: state.companyChoices,
    };
  }

  function rebuildPreview() {
    state.plan = buildPipelineImport({ rows: state.rows }, context(), importOptions());
    state.step = 'preview';
    render();
  }

  function headerOptions() {
    const headers = state.rows[0] || [];
    return [{ value: '-1', label: 'Не импортировать' }, ...headers.map((header, index) => {
      let sample = '';
      for (const row of state.rows.slice(1, 12)) {
        const value = clean(row[index]);
        if (value) { sample = value.length > 32 ? `${value.slice(0, 32)}…` : value; break; }
      }
      const name = clean(header).replace(/\n/g, ' ') || `Колонка ${index + 1}`;
      return { value: String(index), label: sample ? `${name} · ${sample}` : name };
    })];
  }

  function mappingEditor() {
    const options = headerOptions();
    return el('details.pipeline-import-section', { open: true },
      el('summary', {}, `Сопоставление колонок · ${PIPELINE_FIELDS.filter((field) => state.mapping[field.key] >= 0).length} из ${PIPELINE_FIELDS.length}`),
      el('p.field-hint', {}, 'Пустой первый заголовок исходного файла распознаётся как внешний ID. Расчётные итоги и взвешенные суммы сюда не входят.'),
      el('div.csv-fields.pipeline-import-fields', {}, PIPELINE_FIELDS.map((field) => {
        const select = selectControl(options, String(state.mapping[field.key]), (event) => {
          state.mapping[field.key] = Number(event.target.value);
        }, `Колонка для поля «${field.label}»`);
        return el('div.csv-field', {}, el('span.csv-field-label', {}, field.label), select);
      })));
  }

  const dictionaryFields = [
    { field: 'product', key: 'products', label: 'Продукт' },
    { field: 'subproduct', key: 'subproducts', label: 'Подпродукт' },
    { field: 'source', key: 'dealSources', label: 'Источник сделки' },
    { field: 'source', key: 'leadSources', label: 'Источник лида S0' },
    { field: 'channel', key: 'dealChannels', label: 'Канал сделки' },
    { field: 'status', key: 'dealStatuses', label: 'Статус сделки' },
    { field: 'status', key: 'leadStatuses', label: 'Статус лида S0' },
    { field: 'probabilityCategory', key: 'probabilityCategories', label: 'Категория вероятности' },
    { field: 'clientInvestment', key: 'clientInvestments', label: 'Вложения клиента' },
    { field: 'budget', key: 'budgets', label: 'Бюджет' },
    { field: 'purchaseType', key: 'purchaseTypes', label: 'Тип покупки' },
    { field: 'outcome', key: 'dealOutcomes', label: 'Исход' },
    { field: 'closeReason', key: 'dealCloseReasons', label: 'Причина закрытия' },
    { field: 'stage', key: 'stage', label: 'Стадия', stages: true },
  ];

  function dictionaryEditor() {
    const groups = [];
    for (const definition of dictionaryFields) {
      const column = state.mapping[definition.field];
      if (column < 0) continue;
      const values = [...new Set(state.rows.slice(1).map((row) => clean(row[column])).filter(Boolean))];
      if (!values.length) continue;
      const available = definition.stages
        ? (store.stages().length ? store.stages() : DEAL_STAGES).map((stage) => ({ value: stage.id, label: stage.label }))
        : dictionary(store.settings, definition.key).map((entry) => {
          const value = typeof entry === 'string' ? entry : entry.value;
          return { value, label: typeof entry === 'object' && entry.parent ? `${value} · ${entry.parent}` : value };
        });
      const rows = values.map((raw) => {
        const key = pipelineDictionaryKey(definition.key, raw);
        const selected = own(state.dictionaryMappings, key) ? state.dictionaryMappings[key] : '__auto';
        const options = [
          { value: '__auto', label: definition.stages ? 'Распознать автоматически' : 'Точное совпадение или перенести как есть' },
          ...available,
          { value: '__clear', label: 'Не переносить значение' },
        ];
        if (selected !== '__auto' && selected !== '__clear' && !options.some((option) => option.value === selected)) {
          options.splice(1, 0, { value: selected, label: selected });
        }
        const select = selectControl(options, selected, (event) => {
          if (event.target.value === '__auto') delete state.dictionaryMappings[key];
          else state.dictionaryMappings[key] = event.target.value === '__clear' ? '' : event.target.value;
        }, `${definition.label}: значение «${raw}»`);
        return el('div.pipeline-dictionary-row', {}, el('span', {}, raw), el('span.muted', {}, '→'), select);
      });
      groups.push(el('div.pipeline-dictionary-group', {}, el('h4', {}, definition.label), rows));
    }
    return el('details.pipeline-import-section', {},
      el('summary', {}, 'Значения справочников и стадий'),
      el('p.field-hint', {}, 'Можно оставить автоматическое распознавание, выбрать значение CRM или явно не переносить исходное значение.'),
      groups.length ? groups : el('p.muted', {}, 'В сопоставленных колонках нет значений справочников.'));
  }

  function paymentEditor() {
    const columns = paymentColumns(state.rows[0] || []);
    const letters = [...new Set(columns.map((column) => column.letter))];
    const paymentTypes = dictionary(store.settings, 'paymentTypes').map((value) => ({ value, label: value }));
    return el('details.pipeline-import-section', { open: columns.length > 0 },
      el('summary', {}, `Денежные колонки · распознано ${columns.length}`),
      el('p.field-hint', {}, 'Импортируются только исходные суммы Л/Р/О с годом и необязательным кварталом. Значения указаны в млн ₽; годовые итоги, взвешенные суммы и акты не создают дополнительных платежей.'),
      el('div.pipeline-payment-types', {}, letters.map((letter) => {
        const current = state.paymentTypeMappings[letter] ?? '';
        const options = [...paymentTypes];
        if (current && !options.some((option) => option.value === current)) options.push({ value: current, label: current });
        options.push({ value: '', label: 'Не сопоставлено' });
        return labeled(`Тип для «${letter}»`, selectControl(options, current, (event) => {
          state.paymentTypeMappings[letter] = event.target.value;
        }, `Тип платежа для ${letter}`));
      })),
      columns.length ? el('div.pipeline-money-columns', {}, columns.map((column) =>
        el('span', {}, `${column.header} → ФГ${column.fiscalYear}${column.quarter ? ` ${column.quarter}` : ' · квартал не указан'}`)))
        : el('p.form-error', {}, 'Не найдено исходных денежных колонок. Проверьте выбранный лист.'));
  }

  function renderSetup() {
    const sheet = selectControl(book.SheetNames.map((name) => ({ value: name, label: name })), state.sheetName,
      (event) => loadSheet(event.target.value), 'Лист пайплайна');
    const source = el('input.input', { value: state.source, required: true, maxlength: 80,
      'aria-label': 'Источник импорта', oninput: (event) => { state.source = event.target.value; } });
    const mode = selectControl([
      { value: 'both', label: 'Создать и обновить' },
      { value: 'create', label: 'Только создать новые' },
      { value: 'update', label: 'Только обновить существующие' },
    ], state.mode, (event) => { state.mode = event.target.value; }, 'Режим записи');
    const leadAction = selectControl([
      { value: 'skip', label: 'Исключить строки S0' },
      { value: 'lead', label: 'Создать или обновить лиды' },
    ], state.leadAction, (event) => { state.leadAction = event.target.value; }, 'Действие для S0');
    const clearBlanks = el('input', { type: 'checkbox', checked: state.clearBlanks,
      onchange: (event) => { state.clearBlanks = event.target.checked; } });
    const preview = el('button.btn.btn-primary', { type: 'button', disabled: state.mapping.externalId < 0,
      onclick: () => {
        if (!clean(state.source)) { toast('Укажите источник импорта', { icon: 'alert' }); return; }
        rebuildPreview();
      } }, 'Построить предпросмотр');

    content.append(
      el('div.pipeline-import-intro', {},
        el('strong', {}, state.filename),
        el('span', {}, `${state.rows.slice(1).filter((row) => clean(row[state.mapping.externalId])).length} строк с ID · повторный импорт сопоставляется по источнику и внешнему ID`)),
      el('div.pipeline-import-options', {},
        labeled('Лист', sheet), labeled('Источник импорта', source, 'Не меняйте его при повторной загрузке того же пайплайна.'),
        labeled('Режим записи', mode), labeled('Строки S0 «Лид»', leadAction, 'S0 никогда не превращается автоматически в сделку S1.')),
      el('label.check-label.pipeline-clear-blanks', {}, clearBlanks,
        ' Очищать существующие поля при пустой ячейке. Записи и платежи всё равно не удаляются.'),
      mappingEditor(), dictionaryEditor(), paymentEditor(),
      el('div.form-actions.pipeline-import-actions', {},
        el('button.btn.btn-ghost', { type: 'button', onclick: () => modal.close() }, 'Отмена'),
        el('div.grow'), preview),
    );
  }

  function conflictControl(error) {
    if (error.code === 'COMPANY_CONFLICT') {
      const options = [{ value: '', label: 'Выберите контрагента' },
        ...error.candidates.map((company) => ({ value: company.id, label: `${company.name}${company.inn ? ` · ИНН ${company.inn}` : ''}` }))];
      return selectControl(options, state.companyChoices[error.choiceKey] || '', (event) => {
        if (event.target.value) state.companyChoices[error.choiceKey] = event.target.value;
        else delete state.companyChoices[error.choiceKey];
        rebuildPreview();
      }, `Контрагент для строки ${error.choiceKey}`);
    }
    if (error.code === 'EMPLOYEE_CONFLICT') {
      const employees = new Map(store.employees.map((employee) => [employee.id, employee]));
      for (const candidate of error.candidates || []) if (!employees.has(candidate.id)) employees.set(candidate.id, candidate);
      const options = [{ value: '', label: 'Выберите сотрудника CRM' },
        ...[...employees.values()].map((employee) => ({ value: employee.id, label: employee.name })),
        { value: 'skip', label: 'Не переносить этого продавца' }];
      return selectControl(options, state.employeeMappings[error.employeeKey] || '', (event) => {
        if (event.target.value) state.employeeMappings[error.employeeKey] = event.target.value;
        else delete state.employeeMappings[error.employeeKey];
        rebuildPreview();
      }, `Сотрудник вместо «${error.raw}»`);
    }
    return null;
  }

  function issuesTable(rows) {
    const issues = rowErrors(rows);
    if (!issues.length) return null;
    return el('section.pipeline-import-issues', {},
      el('h3', {}, 'Ошибки, конфликты и предупреждения'),
      issues.map((row) => el('article.pipeline-import-issue', {},
        el('strong', {}, `Строка ${row.rowNumber}${row.externalId ? ` · ${row.externalId}` : ''}`),
        row.errors.map((error) => el('div.pipeline-import-error', {}, el('span', {}, error.message), conflictControl(error))),
        row.warnings.map((warning) => el('p.field-hint', {}, warning)))));
  }

  function paymentsPreview(rows) {
    const imported = rows.filter((row) => ['create', 'update'].includes(row.action) && row.payments.length);
    if (!imported.length) return null;
    const body = el('tbody', {}, imported.flatMap((row) => row.payments.map((payment) => el('tr', {},
      el('td', {}, `${row.rowNumber} · ${row.externalId}`), el('td', {}, payment.header),
      el('td', {}, String(payment.fiscalYear)), el('td', {}, payment.quarter || 'Не указан'), el('td', {}, payment.type),
      el('td.num', {}, number(payment.millions)), el('td.num', {}, rubles(payment.amount))))));
    return el('details.pipeline-import-section', {},
      el('summary', {}, `Детализация платежей · ${imported.reduce((sum, row) => sum + row.payments.length, 0)}`),
      el('div.table-wrap', {}, el('table.data-table.compact', {},
        el('thead', {}, el('tr', {}, ['Строка', 'Колонка', 'ФГ', 'Квартал', 'Тип', 'млн ₽', 'Рубли'].map((label) => el('th', {}, label)))),
        body)));
  }

  function renderPreview() {
    const plan = state.plan;
    const summary = plan.summary;
    const importButton = el('button.btn.btn-primary', { type: 'button', disabled: !summary.ready || state.busy,
      onclick: async () => {
        state.busy = true;
        importButton.disabled = true;
        importButton.textContent = 'Импорт…';
        try {
          await store.saveSnapshot('XLSX импорт пайплайна');
          await store.applyPipelineImport(plan);
          modal.close();
          showPipelineImportReport(plan);
        } catch (error) {
          console.error(error);
          state.busy = false;
          importButton.disabled = false;
          importButton.textContent = `Импортировать ${summary.ready} строк`;
          toast(error.message || 'Импорт не выполнен; данные не изменены', { icon: 'alert' });
        }
      } }, `Импортировать ${summary.ready} строк`);

    content.append(
      el('div.pipeline-import-summary', {},
        [['Готово', summary.ready], ['Ошибки', summary.errors], ['Пропущено', summary.skipped],
          ['Новые сделки', summary.created], ['Обновления сделок', summary.updated],
          ['Сумма, млн ₽', number(summary.amountMillions)]].map(([label, value]) =>
          el('div', {}, el('span', {}, label), el('strong', {}, String(value))))),
      el('p.field-hint', {}, `После перевода: ${rubles(summary.amountRubles)}. Строки с ошибками не записываются; все их новые связи отменяются.`),
      issuesTable(plan.rows),
      el('div.table-wrap.pipeline-preview-table', {}, el('table.data-table', {},
        el('thead', {}, el('tr', {}, ['Строка', 'Действие', 'Сделка / лид', 'Контрагент', 'Стадия', 'Контакты', 'Платежи', 'млн ₽', 'Рубли'].map((label) => el('th', {}, label)))),
        el('tbody', {}, plan.rows.length ? plan.rows.map((row) => el('tr', { className: `import-row-${row.action}` },
          el('td', {}, `${row.rowNumber}${row.externalId ? ` · ${row.externalId}` : ''}`),
          el('td', {}, el('span.status-pill', {}, actionLabels[row.action] || row.action)),
          el('td', {}, row.name || row.skipReason || '—'), el('td', {}, row.companyName || '—'),
          el('td', {}, row.stage || '—'), el('td.num', {}, String(row.contactsCount || 0)),
          el('td.num', {}, String(row.paymentsCount || 0)),
          el('td.num', {}, number(row.sourceAmountMillions)), el('td.num', {}, rubles(row.sourceAmountRubles))))
          : el('tr', {}, el('td', { colspan: 9 }, 'На листе нет строк с данными'))))),
      paymentsPreview(plan.rows),
      el('div.form-actions.pipeline-import-actions', {},
        el('button.btn.btn-ghost', { type: 'button', disabled: state.busy, onclick: () => { state.step = 'setup'; render(); } }, 'Изменить сопоставление'),
        el('div.grow'), importButton),
    );
  }

  function render() {
    clear(content);
    if (state.step === 'preview' && state.plan) renderPreview();
    else renderSetup();
  }

  state.rows = pipelineSheetRows(book, state.sheetName).rows;
  state.mapping = autoPipelineMapping(state.rows[0]);
  render();
  return modal;
}

function showPipelineImportReport(plan) {
  const summary = plan.summary;
  const content = el('div', {},
    el('div.csv-results', {},
      resultLine('Создано сделок', summary.created, 'good'),
      resultLine('Обновлено сделок', summary.updated),
      resultLine('Создано / обновлено лидов', `${summary.leadsCreated} / ${summary.leadsUpdated}`),
      resultLine('Создано / обновлено контрагентов', `${summary.companiesCreated} / ${summary.companiesUpdated}`),
      resultLine('Создано / обновлено контактов', `${summary.contactsCreated} / ${summary.contactsUpdated}`),
      resultLine('Создано / обновлено платежей', `${summary.paymentsCreated} / ${summary.paymentsUpdated}`),
      resultLine('Сумма импортированного графика', rubles(summary.amountRubles)),
      resultLine('Пропущено / с ошибками', `${summary.skipped} / ${summary.errors}`, summary.errors ? '' : 'muted')),
    summary.errors ? el('div.pipeline-import-report-errors', {},
      el('h3', {}, 'Не импортированные строки'),
      plan.rows.filter((row) => row.action === 'error').map((row) => el('p', {},
        el('strong', {}, `Строка ${row.rowNumber}: `), row.errors.map((error) => error.message).join('; ')))) : null,
    el('p.settings-note.mt-sm', {}, 'Перед записью сохранена копия данных: «Настройки» → «Вернуть прежние данные».'),
    el('div.row.row-end.mt-sm', {}, el('button.btn.btn-primary', { type: 'button', onclick: () => report.close() }, 'Готово')),
  );
  const report = openModal({ title: 'Отчёт об импорте', content });
  toast(`Импорт завершён: ${summary.ready} строк`, { icon: 'check' });
}
