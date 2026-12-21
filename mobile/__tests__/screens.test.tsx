import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';
import React from 'react';
import { ApiError } from '../src/api/client';
import { txn, withQuery } from './fixtures';

const mockSubmitOrQueue = jest.fn();
const mockSignIn = jest.fn();
const mockGet = jest.fn();
const mockRemove = jest.fn();

jest.mock('../src/offline/SyncProvider', () => ({
  useSync: () => ({ submitOrQueue: mockSubmitOrQueue, drafts: [], online: true, syncing: false, lastReport: null,
    syncNow: jest.fn(), discard: jest.fn(), updateDraft: jest.fn() }),
}));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ signIn: mockSignIn, notice: null, clearNotice: jest.fn(), prefs: null, profile: null }),
}));
jest.mock('../src/data', () => ({
  ...jest.requireActual('../src/data'),
  useAccounts: () => ({ data: jest.requireActual('./fixtures').ACCOUNTS }),
  useCategories: () => ({ data: jest.requireActual('./fixtures').CATEGORIES }),
  usePaymentMethods: () => ({ data: [] }),
  useDisplayPrefs: () => ({ currency: 'INR', format: 'indian', dateFormat: 'DD/MM/YYYY', timezone: 'Asia/Kolkata' }),
}));
jest.mock('../src/api/endpoints', () => ({
  transactions: { get: (...a: unknown[]) => mockGet(...a), remove: (...a: unknown[]) => mockRemove(...a), audit: jest.fn(async () => []) },
  auth: {},
}));

/* eslint-disable @typescript-eslint/no-require-imports */
const NewEntry = require('../app/transaction/new').default;
const Detail = require('../app/transaction/[id]').default;
const SignIn = require('../app/(auth)/sign-in').default;

const writeResult = (over = {}) => ({ status: 'saved', result: { transaction: txn(), idempotent_replay: false, possible_duplicates: [], ...over } });

beforeEach(() => {
  jest.clearAllMocks();
  (useLocalSearchParams as jest.Mock).mockReturnValue({});
});

describe('New entry screen', () => {
  it('saves an expense with the default account, sending a decimal string', async () => {
    mockSubmitOrQueue.mockResolvedValue(writeResult());
    await render(withQuery(<NewEntry />));
    await fireEvent.changeText(screen.getByLabelText('Amount in INR'), '250.50');
    await fireEvent.press(screen.getByRole('button', { name: 'Food & Dining' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Save expense' }));
    await waitFor(() => expect(router.back).toHaveBeenCalled());
    const [kind, payload] = mockSubmitOrQueue.mock.calls[0];
    expect(kind).toBe('transaction');
    expect(payload).toMatchObject({ type: 'expense', amount: '250.50', currency: 'INR', category_id: 'sys-exp-food', account_id: 'a1' });
  });

  it('blocks invalid amounts on the device before any request', async () => {
    await render(withQuery(<NewEntry />));
    await fireEvent.changeText(screen.getByLabelText('Amount in INR'), '10.999');
    await fireEvent.press(screen.getByRole('button', { name: 'Save expense' }));
    expect(screen.getByText('INR allows 2 decimal places')).toBeTruthy();
    expect(mockSubmitOrQueue).not.toHaveBeenCalled();
  });

  it('a rapid double tap submits only once', async () => {
    let resolve!: (v: unknown) => void;
    mockSubmitOrQueue.mockReturnValue(new Promise((r) => { resolve = r; }));
    await render(withQuery(<NewEntry />));
    await fireEvent.changeText(screen.getByLabelText('Amount in INR'), '99');
    const save = screen.getByRole('button', { name: 'Save expense' });
    await fireEvent.press(save);
    await fireEvent.press(save); // request still in flight
    resolve(writeResult());
    await waitFor(() => expect(router.back).toHaveBeenCalled());
    expect(mockSubmitOrQueue).toHaveBeenCalledTimes(1);
  });

  it('offline: the entry is queued as a draft and the user is told it is NOT in the ledger yet', async () => {
    mockSubmitOrQueue.mockResolvedValue({ status: 'queued', draft: {} });
    await render(withQuery(<NewEntry />));
    await fireEvent.changeText(screen.getByLabelText('Amount in INR'), '40');
    await fireEvent.press(screen.getByRole('button', { name: 'Save expense' }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith({ pathname: '/drafts', params: { justQueued: '1' } }));
    expect(router.back).not.toHaveBeenCalled();
  });

  it('server validation errors are shown and nothing is reported as saved', async () => {
    mockSubmitOrQueue.mockRejectedValue(new ApiError({ status: 422, code: 'validation_failed', message: 'Please fix the highlighted fields.',
      details: { account_id: ['This account is inactive.'] } }));
    await render(withQuery(<NewEntry />));
    await fireEvent.changeText(screen.getByLabelText('Amount in INR'), '40');
    await fireEvent.press(screen.getByRole('button', { name: 'Save expense' }));
    expect(await screen.findByText('Please fix the highlighted fields.')).toBeTruthy();
    expect(router.back).not.toHaveBeenCalled();
  });

  it('transfer requires two different accounts', async () => {
    await render(withQuery(<NewEntry />));
    await fireEvent.press(screen.getByRole('tab', { name: 'Transfer' }));
    await fireEvent.changeText(screen.getByLabelText('Amount in INR'), '500');
    await fireEvent.press(screen.getByRole('button', { name: 'Save transfer' }));
    expect(screen.getByText('Choose the account money arrives in')).toBeTruthy();
    expect(mockSubmitOrQueue).not.toHaveBeenCalled();
  });

  it('shows possible duplicates after saving instead of hiding them', async () => {
    mockSubmitOrQueue.mockResolvedValue(writeResult({ possible_duplicates: [
      { transaction: txn({ id: 't0', display_title: 'Lunch earlier' }), reasons: ['Same amount', 'Within 24 hours'], strength: 'high' }] }));
    await render(withQuery(<NewEntry />));
    await fireEvent.changeText(screen.getByLabelText('Amount in INR'), '250.50');
    await fireEvent.press(screen.getByRole('button', { name: 'Save expense' }));
    expect(await screen.findByText('Saved — possible duplicate')).toBeTruthy();
    expect(screen.getByText('Same amount · Within 24 hours')).toBeTruthy();
  });
});

describe('Transaction detail — deletion', () => {
  it('requires confirmation, sends the version, and warns about linked refunds', async () => {
    (useLocalSearchParams as jest.Mock).mockReturnValue({ id: 't1' });
    const refund = txn({ id: 'r1', type: 'refund', display_title: 'Refund: Lunch', amount_minor: 5000, refund_of_id: 't1' });
    mockGet.mockResolvedValue({ transaction: txn({ version: 3, refunded_minor: 5000, refundable_minor: 20050 }), original_expense: null,
      linked_refunds: [refund], possible_duplicates: [] });
    mockRemove.mockResolvedValue(txn({ is_deleted: true }));
    await render(withQuery(<Detail />));
    await fireEvent.press(await screen.findByRole('button', { name: 'Delete' }));
    expect(mockRemove).not.toHaveBeenCalled();
    expect(screen.getByText(/1 linked refund\(s\) will be deleted with it/)).toBeTruthy();
    const confirmButtons = screen.getAllByRole('button', { name: 'Delete' });
    await fireEvent.press(confirmButtons[confirmButtons.length - 1]);
    await waitFor(() => expect(mockRemove).toHaveBeenCalledWith('t1', 3, true));
  });

  it('a version conflict is reported, not swallowed', async () => {
    (useLocalSearchParams as jest.Mock).mockReturnValue({ id: 't1' });
    mockGet.mockResolvedValue({ transaction: txn(), original_expense: null, linked_refunds: [], possible_duplicates: [] });
    mockRemove.mockRejectedValue(new ApiError({ status: 409, code: 'version_conflict', message: 'Changed' }));
    await render(withQuery(<Detail />));
    await fireEvent.press(await screen.findByRole('button', { name: 'Delete' }));
    const confirmButtons = screen.getAllByRole('button', { name: 'Delete' });
    await fireEvent.press(confirmButtons[confirmButtons.length - 1]);
    expect(await screen.findByText(/changed on another device/)).toBeTruthy();
    expect(router.back).not.toHaveBeenCalled();
  });
});

describe('Sign in', () => {
  it('validates locally, then signs in', async () => {
    mockSignIn.mockResolvedValue(undefined);
    await render(<SignIn />);
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByText('Enter your email and password.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Email'), ' user@example.com ');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'correct horse battery');
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(mockSignIn).toHaveBeenCalledWith('user@example.com', 'correct horse battery'));
  });

  it('routes unverified users to email verification', async () => {
    mockSignIn.mockRejectedValue(new ApiError({ status: 403, code: 'email_not_verified', message: 'Verify first' }));
    await render(<SignIn />);
    await fireEvent.changeText(screen.getByLabelText('Email'), 'user@example.com');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'correct horse battery');
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith({ pathname: '/verify', params: { email: 'user@example.com' } }));
  });
});
