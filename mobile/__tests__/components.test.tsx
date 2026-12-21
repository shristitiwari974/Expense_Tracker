import { fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Platform } from 'react-native';
import { AmountInput, Button, ConfirmSheet, Money } from '../src/ui/components';
import { TransactionRow } from '../src/screens/TransactionRow';
import { txn } from './fixtures';

describe(`UI primitives on ${Platform.OS}`, () => {
  it('Button exposes role, label and disabled/busy state for screen readers', async () => {
    const onPress = jest.fn();
    await render(<Button title="Save expense" onPress={onPress} loading />);
    const btn = screen.getByRole('button', { name: 'Save expense' });
    expect(btn.props.accessibilityState).toMatchObject({ disabled: true, busy: true });
    await fireEvent.press(btn);
    expect(onPress).not.toHaveBeenCalled();
  });

  it('AmountInput uses a decimal keypad and a currency-specific label', async () => {
    await render(<AmountInput value="" onChangeText={() => {}} currency="INR" error="Enter an amount" />);
    const input = screen.getByLabelText('Amount in INR');
    expect(input.props.keyboardType).toBe('decimal-pad');
    expect(screen.getByText('Enter an amount')).toBeTruthy();
  });

  it('Money renders integer minor units with the right sign per type', async () => {
    await render(<>
      <Money minor={25050} currency="INR" typeHint="expense" signed />
      <Money minor={10000000} currency="INR" typeHint="income" signed />
      <Money minor={5000} currency="INR" typeHint="transfer" signed />
    </>);
    expect(screen.getByText('−₹250.50')).toBeTruthy();
    expect(screen.getByText('+₹1,00,000.00')).toBeTruthy();
    expect(screen.getByText('₹50.00')).toBeTruthy(); // transfers are neither + nor −
  });

  it('ConfirmSheet shows details and only confirms on explicit press', async () => {
    const onConfirm = jest.fn();
    const onCancel = jest.fn();
    await render(<ConfirmSheet visible title="Delete this entry?" confirmLabel="Delete" danger onConfirm={onConfirm} onCancel={onCancel}>
      <TransactionRow t={txn()} format="indian" />
    </ConfirmSheet>);
    expect(screen.getByText('Lunch')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(onConfirm).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('TransactionRow describes transfers by accounts and announces pending status', async () => {
    await render(<TransactionRow format="indian" t={txn({ type: 'transfer', display_title: 'Transfer', category: null,
      counter_account: { id: 'a2', name: 'Paytm Wallet' }, status: 'pending' })} />);
    expect(screen.getByText('HDFC Savings → Paytm Wallet')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Transfer, Transfer, ₹250.50, pending/ })).toBeTruthy();
  });
});
