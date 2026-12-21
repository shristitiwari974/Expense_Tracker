import { Redirect } from 'expo-router';
import React from 'react';
import { useAuth } from '../src/auth/AuthProvider';

/** Entry route: send the user to their ledger or to sign-in. */
export default function Index() {
  const { status } = useAuth();
  return <Redirect href={status === 'signedIn' ? '/home' : '/sign-in'} />;
}
