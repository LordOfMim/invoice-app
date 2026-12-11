'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

const load = createLoader();
const { planIssue, applyIssue } = load('src/app/invoices/[id]/issue.ts');

const documents = [
  { id: 'a', invoiceNumber: '2026-029', invoiceDate: '2026-11-20', createdAt: '2026-11-20T08:00:00Z' },
  { id: 'b', invoiceNumber: '2026-030', invoiceDate: '2026-11-26', createdAt: '2026-11-26T08:00:00Z' },
  { id: 'draft', invoiceNumber: '', invoiceDate: '2026-11-28', createdAt: '2026-11-28T08:00:00Z' },
];

function draft(overrides = {}) {
  return { id: 'draft', invoiceNumber: '', invoiceDate: '2026-11-28', dueDate: '2026-12-12', lineItems: [{ id: 'x', unitPrice: 100 }], ...overrides };
}

test('a draft from an earlier day gets the next number, today as date and the same payment term', () => {
  const plan = planIssue(draft(), documents, '2026-12-05');
  assert.deepEqual(plan, { invoiceNumber: '2026-031', invoiceDate: '2026-12-05', dueDate: '2026-12-19', movedDays: 7 });
});

test('a draft dated today or later keeps its dates', () => {
  assert.deepEqual(planIssue(draft({ invoiceDate: '2026-12-05', dueDate: '2026-12-19' }), documents, '2026-12-05'),
    { invoiceNumber: '2026-031', invoiceDate: '2026-12-05', dueDate: '2026-12-19', movedDays: 0 });
  assert.deepEqual(planIssue(draft({ invoiceDate: '2026-12-10', dueDate: '2026-12-24' }), documents, '2026-12-05'),
    { invoiceNumber: '2026-031', invoiceDate: '2026-12-10', dueDate: '2026-12-24', movedDays: 0 });
});

test('the move keeps the term across a month and a clock change', () => {
  const plan = planIssue(draft({ invoiceDate: '2026-10-20', dueDate: '2026-11-03' }), documents, '2026-11-02');
  assert.equal(plan.movedDays, 13);
  assert.equal(plan.dueDate, '2026-11-16');
});

test('an empty or broken due date stays as it is', () => {
  assert.equal(planIssue(draft({ dueDate: '' }), documents, '2026-12-05').dueDate, '');
});

test('the draft itself is not counted for the next number; the first number starts the year', () => {
  assert.equal(planIssue(draft(), [documents[2]], '2026-12-05').invoiceNumber, '2026-001');
});

test('applying changes only number and dates, never amounts; a numbered invoice stays as it is', () => {
  const invoice = draft();
  const plan = planIssue(invoice, documents, '2026-12-05');
  const issued = applyIssue(invoice, plan);
  assert.deepEqual(issued, { ...invoice, invoiceNumber: '2026-031', invoiceDate: '2026-12-05', dueDate: '2026-12-19' });
  assert.equal(issued.lineItems, invoice.lineItems);
  const numbered = draft({ invoiceNumber: '2026-040' });
  assert.equal(applyIssue(numbered, plan), numbered);
});

test('the output an invoice is issued in is kept with it, as an additive field next to the existing e-invoice details', () => {
  const invoice = draft({ einvoice: { buyerReference: '04011000-12345-03' } });
  const plan = planIssue(invoice, documents, '2026-12-05');
  const issued = applyIssue(invoice, plan, 'xrechnung');
  assert.deepEqual(issued.einvoice, { buyerReference: '04011000-12345-03', output: 'xrechnung' });
  assert.equal(applyIssue(draft(), plan, 'pdf').einvoice.output, 'pdf');
  // Without a choice nothing is added; a numbered invoice keeps what it has.
  assert.equal(applyIssue(draft(), plan).einvoice, draft().einvoice);
  const numbered = draft({ invoiceNumber: '2026-040' });
  assert.equal(applyIssue(numbered, plan, 'zugferd'), numbered);
});
