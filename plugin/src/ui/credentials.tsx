/* Credentials typed once: written to a Secret of the hub's namespace, never read back. */

import Box from '@mui/material/Box';
import TextField from '@mui/material/TextField';
import React from 'react';
import { useFeed } from '../api/feeds';
import { Obj } from '../model/types';
import { Field, RadioRows, TextInput } from './form';
import { useTokens } from './useTokens';

export type AuthKind = 'none' | 'keep' | 'password' | 'ssh';

export interface Auth {
  kind: AuthKind;
  username?: string;
  password?: string;
  sshPrivateKey?: string;
  knownHosts?: string;
}

export function authProblem(a: Auth): string | null {
  if (a.kind === 'password' && !a.password) return 'Type the token or password';
  if (a.kind === 'ssh' && !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(a.sshPrivateKey ?? ''))
    return 'Paste the private key, its first and last lines included';
  if (a.kind === 'ssh' && !a.knownHosts?.trim())
    return "Add the server's known hosts line: ssh-keyscan prints it";
  return null;
}

/** The hub's namespace, where the credentials it reads live. */
export function useHubNamespace(): string {
  const d = useFeed('deployments');
  return (
    d.items.find(o => o.metadata.labels?.['app.kubernetes.io/name'] === 'galleria-hub')?.metadata
      .namespace ?? 'galleria'
  );
}

export function credentialSecret(name: string, namespace: string, a: Auth): Obj | null {
  if (a.kind === 'none' || a.kind === 'keep') return null;
  const end = (s: string) => (s.endsWith('\n') ? s : `${s}\n`);
  const stringData: Record<string, string> =
    a.kind === 'password'
      ? { username: a.username || 'git', password: a.password ?? '' }
      : {
          sshPrivateKey: end(a.sshPrivateKey ?? ''),
          ...(a.knownHosts?.trim() ? { knownHosts: end(a.knownHosts) } : {}),
        };
  return {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name, namespace, labels: { 'app.kubernetes.io/managed-by': 'galleria' } },
    stringData,
  } as Obj;
}

export function SecretInput({
  id,
  value,
  onChange,
  multiline,
  placeholder,
}: {
  id: string;
  value?: string;
  onChange: (v: string) => void;
  multiline?: boolean;
  placeholder?: string;
}) {
  const t = useTokens();
  return (
    <TextField
      id={id}
      size="small"
      type={multiline ? 'text' : 'password'}
      multiline={multiline}
      minRows={multiline ? 4 : undefined}
      maxRows={10}
      value={value ?? ''}
      placeholder={placeholder}
      onChange={e => onChange(e.target.value)}
      inputProps={{
        spellCheck: false,
        autoComplete: 'new-password',
        style: multiline ? { fontFamily: t.font.mono, fontSize: t.type.small } : undefined,
      }}
      sx={{ width: '100%', maxWidth: multiline ? 640 : 360 }}
    />
  );
}

export function AuthInput({
  value,
  onChange,
  ssh,
  hasOne,
  help,
}: {
  value: Auth;
  onChange: (a: Auth) => void;
  ssh?: boolean;
  hasOne?: boolean;
  help?: React.ReactNode;
}) {
  return (
    <RadioRows<AuthKind>
      name="auth"
      label="How it signs in"
      value={value.kind}
      onChange={kind => onChange({ ...value, kind })}
      choices={[
        ...(hasOne
          ? [
              {
                value: 'keep' as const,
                title: 'As now',
                text: 'The stored credentials stay. Galleria cannot show them.',
              },
            ]
          : []),
        {
          value: 'none',
          title: 'Without signing in',
          text: ssh
            ? 'Enough to read a public repository, not to write to it.'
            : 'The repository is public.',
        },
        {
          value: 'password',
          title: ssh ? 'With an access token' : 'With a user and a password',
          text: help,
          extra: (
            <Box>
              <Field label="User" id="a-user">
                <TextInput
                  id="a-user"
                  value={value.username}
                  onChange={username => onChange({ ...value, username })}
                  placeholder={ssh ? 'git' : undefined}
                />
              </Field>
              <Field label={ssh ? 'Token' : 'Password'} id="a-pass">
                <SecretInput
                  id="a-pass"
                  value={value.password}
                  onChange={password => onChange({ ...value, password })}
                />
              </Field>
            </Box>
          ),
        },
        ...(ssh
          ? [
              {
                value: 'ssh' as const,
                title: 'With an SSH key',
                text: 'For addresses such as git@host:owner/repository.git.',
                extra: (
                  <Box>
                    <Field label="Private key" id="a-key">
                      <SecretInput
                        id="a-key"
                        multiline
                        value={value.sshPrivateKey}
                        onChange={sshPrivateKey => onChange({ ...value, sshPrivateKey })}
                        placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                      />
                    </Field>
                    <Field
                      label="Known hosts"
                      id="a-hosts"
                      help="The server's own keys, as ssh-keyscan prints them. Argo CD knows those of GitHub, GitLab and Bitbucket; another server's go in its list too (argocd-ssh-known-hosts-cm)."
                    >
                      <SecretInput
                        id="a-hosts"
                        multiline
                        value={value.knownHosts}
                        onChange={knownHosts => onChange({ ...value, knownHosts })}
                      />
                    </Field>
                  </Box>
                ),
              },
            ]
          : []),
      ]}
    />
  );
}
