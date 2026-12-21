import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import { ApiError } from '../src/api/client';
import type { AiAction, AiChatResult } from '../src/api/types';
import { txn, withQuery } from './fixtures';

const mockChat = jest.fn();
const mockConfirm = jest.fn();
const mockCancel = jest.fn();

jest.mock('../src/api/endpoints', () => ({
  ai: {
    chat: (...a: unknown[]) => mockChat(...a),
    confirm: (...a: unknown[]) => mockConfirm(...a),
    cancel: (...a: unknown[]) => mockCancel(...a),
  },
}));
jest.mock('../src/data', () => ({
  ...jest.requireActual('../src/data'),
  useDisplayPrefs: () => ({ currency: 'INR', format: 'indian', dateFormat: 'DD/MM/YYYY', timezone: 'Asia/Kolkata' }),
}));

/* eslint-disable @typescript-eslint/no-require-imports */
const Ask = require('../app/(tabs)/ask').default;

const reply = (text: string, actions: AiAction[] = [], over: Partial<AiChatResult> = {}): AiChatResult => ({
  conversation_id: 'conv1', reply: text, actions, degraded: false, idempotent_replay: false, ...over,
});

async function type(text: string) {
  await fireEvent.changeText(screen.getByLabelText('Message the assistant'), text);
  await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
}

// The first render of the chat list is slow on a cold Jest worker.
jest.setTimeout(20000);

beforeEach(() => jest.clearAllMocks());

describe('Ask AI chat', () => {
  it('shows suggested questions and sends one when tapped', async () => {
    mockChat.mockResolvedValue(reply('This month you spent ₹1,250.'));
    await render(withQuery(<Ask />));
    await fireEvent.press(screen.getByRole('button', { name: 'How much did I spend this month?' }));
    await waitFor(() => expect(screen.getByText('This month you spent ₹1,250.')).toBeTruthy());
    const [text, conv, key] = mockChat.mock.calls[0];
    expect(text).toBe('How much did I spend this month?');
    expect(conv).toBeNull();
    expect(typeof key).toBe('string');
  });

  it('shows the saved entry from the server, and the follow-up uses the same conversation', async () => {
    mockChat.mockResolvedValueOnce(reply('Added ₹500 for groceries.', [{
      type: 'transaction_created', idempotent_replay: false, possible_duplicates: [],
      transaction: txn({ id: 't9', display_title: 'Groceries', amount_minor: 50000, amount: '500.00' }),
    }]));
    await render(withQuery(<Ask />));
    await type('I spent 500 on groceries today');
    await waitFor(() => expect(screen.getByText('SAVED TO YOUR LEDGER')).toBeTruthy());
    expect(screen.getByText('Groceries')).toBeTruthy();

    mockChat.mockResolvedValueOnce(reply('Added snacks too.'));
    await type('Also add 200 for snacks');
    await waitFor(() => expect(screen.getByText('Added snacks too.')).toBeTruthy());
    expect(mockChat.mock.calls[1][1]).toBe('conv1');
    expect(mockChat.mock.calls[1][2]).not.toBe(mockChat.mock.calls[0][2]); // a new message gets a new key
  });

  it('a failed send says nothing was saved, and Retry reuses the same key', async () => {
    mockChat.mockRejectedValueOnce(new ApiError({ status: 0, code: 'network_error', message: 'No connection', network: true }));
    await render(withQuery(<Ask />));
    await type('Add 200 for lunch');
    await waitFor(() => expect(screen.getByText('Not sent: no connection to the server. Nothing was saved.')).toBeTruthy());
    mockChat.mockResolvedValueOnce(reply('Added lunch.'));
    await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Added lunch.')).toBeTruthy());
    expect(mockChat).toHaveBeenCalledTimes(2);
    expect(mockChat.mock.calls[1][2]).toBe(mockChat.mock.calls[0][2]);
    expect(screen.getAllByText('Add 200 for lunch')).toHaveLength(1);
    expect(screen.queryByText(/Not sent/)).toBeNull();
  });

  it('sends a message only once while one is in flight', async () => {
    let resolve: (v: AiChatResult) => void = () => {};
    mockChat.mockImplementation(() => new Promise((r) => { resolve = r; }));
    await render(withQuery(<Ask />));
    await type('first');
    await fireEvent.changeText(screen.getByLabelText('Message the assistant'), 'second');
    await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
    expect(mockChat).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Assistant is working')).toBeTruthy();
    resolve(reply('ok'));
    await waitFor(() => expect(screen.getByText('ok')).toBeTruthy());
  });

  it('deletes only after the user taps Delete on the confirmation card', async () => {
    mockChat.mockResolvedValue(reply('Tap Delete to confirm.', [{
      type: 'confirm_delete', action_id: 'act1', expires_in_seconds: 600,
      transaction: txn({ id: 't3', display_title: 'Chips', amount_minor: 9000 }),
    }]));
    mockConfirm.mockResolvedValue({ status: 'deleted', transaction_id: 't3', already_done: false });
    await render(withQuery(<Ask />));
    await type('Delete my last expense');
    await waitFor(() => expect(screen.getByText('DELETE THIS ENTRY?')).toBeTruthy());
    expect(mockConfirm).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.getByText('Chips was removed from your ledger.')).toBeTruthy());
    expect(mockConfirm).toHaveBeenCalledWith('act1');
  });

  it('Keep cancels the proposal, and a stale entry is not deleted', async () => {
    mockChat.mockResolvedValueOnce(reply('Confirm?', [{
      type: 'confirm_delete', action_id: 'act1', expires_in_seconds: 600, transaction: txn({ id: 't3' }),
    }]));
    mockCancel.mockResolvedValue({ status: 'cancelled', transaction_id: null, already_done: false });
    await render(withQuery(<Ask />));
    await type('delete lunch');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Keep' })).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(screen.getByText('Nothing was deleted.')).toBeTruthy());
    expect(mockCancel).toHaveBeenCalledWith('act1');

    mockChat.mockResolvedValueOnce(reply('Confirm?', [{
      type: 'confirm_delete', action_id: 'act2', expires_in_seconds: 600, transaction: txn({ id: 't4' }),
    }]));
    mockConfirm.mockRejectedValueOnce(new ApiError({ status: 409, code: 'version_conflict', message: 'changed' }));
    await type('delete lunch again');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.getByText(/so it was not deleted/)).toBeTruthy());
  });

  it('ambiguous matches are shown as choices; picking one sends its id', async () => {
    mockChat.mockResolvedValueOnce(reply('Which lunch?', [{
      type: 'choose_transaction', purpose: 'update',
      items: [txn({ id: 'tA', display_title: 'Lunch', occurred_on_local: '2026-12-19' }),
        txn({ id: 'tB', display_title: 'Lunch with team', occurred_on_local: '2026-12-20' })],
    }]));
    await render(withQuery(<Ask />));
    await type('change my lunch to 350');
    await waitFor(() => expect(screen.getByText('WHICH ONE SHOULD I UPDATE?')).toBeTruthy());
    mockChat.mockResolvedValueOnce(reply('Changed.'));
    await fireEvent.press(screen.getByRole('button', { name: /Choose Lunch with team/ }));
    await waitFor(() => expect(mockChat).toHaveBeenCalledTimes(2));
    expect(mockChat.mock.calls[1][0]).toContain('transaction_id tB');
  });

  it('shows server-computed summary figures', async () => {
    mockChat.mockResolvedValue(reply('You spent ₹1,05,050 this month.', [{
      type: 'spending_summary', label: 'This month', date_from: '2026-12-01', date_to: '2026-12-20', currency: 'INR',
      net_spending_minor: 10505000, expense_total_minor: 10525000, refund_total_minor: 20000, income_total_minor: 0,
      net_cash_flow_minor: -10505000, transaction_count: 3, by_category: [{ name: 'Groceries', net_spending_minor: 10505000 }],
      category: null, comparison: { date_from: '2026-11-01', date_to: '2026-11-20', net_spending_minor: 0, change_minor: 10505000, change_percent: null },
      biggest_expenses: [],
    }]));
    await render(withQuery(<Ask />));
    await type('How much did I spend this month?');
    await waitFor(() => expect(screen.getByText('THIS MONTH')).toBeTruthy());
    expect(screen.getAllByText('₹1,05,050.00').length).toBeGreaterThan(0);
  });

  it('when the assistant is not set up, the error is shown and nothing claims success', async () => {
    mockChat.mockRejectedValue(new ApiError({ status: 503, code: 'ai_unavailable', message: "The AI assistant isn't set up on the server yet." }));
    await render(withQuery(<Ask />));
    await type('Add 200 for lunch');
    await waitFor(() => expect(screen.getByText("The AI assistant isn't set up on the server yet.")).toBeTruthy());
    expect(screen.queryByText(/SAVED/)).toBeNull();
  });
});
