/**
 * Phase 0 Payload-First Security TDD Test Suite for Painel de ROI
 * Verifies all 12 "Dirty Dozen" adversarial payloads against firestore.rules.
 * Designed for @firebase/rules-unit-testing against Firestore Emulator.
 */
import fs from 'node:fs';

export const DIRTY_DOZEN_CASES = [
  {
    name: '1. Unauthenticated client creation',
    auth: null,
    op: 'create',
    path: 'users/userA/clients/c1',
    data: { ownerId: 'userA', person: 'Ana', company: 'Loja', createdAt: 'REQUEST_TIME', updatedAt: 'REQUEST_TIME' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '2. Unverified email write',
    auth: { uid: 'userA', token: { email_verified: false } },
    op: 'create',
    path: 'users/userA/clients/c1',
    data: { ownerId: 'userA', person: 'Ana', company: 'Loja', createdAt: 'REQUEST_TIME', updatedAt: 'REQUEST_TIME' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '3. Cross-tenant access (User A -> User B)',
    auth: { uid: 'userA', token: { email_verified: true } },
    op: 'get',
    path: 'users/userB/clients/c1',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '4. Owner spoofing in payload',
    auth: { uid: 'userA', token: { email_verified: true } },
    op: 'create',
    path: 'users/userA/clients/c1',
    data: { ownerId: 'userB', person: 'Ana', company: 'Loja', createdAt: 'REQUEST_TIME', updatedAt: 'REQUEST_TIME' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '5. Ghost/shadow field injection (isAdmin)',
    auth: { uid: 'userA', token: { email_verified: true } },
    op: 'create',
    path: 'users/userA/clients/c1',
    data: { ownerId: 'userA', person: 'Ana', company: 'Loja', isAdmin: true, createdAt: 'REQUEST_TIME', updatedAt: 'REQUEST_TIME' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '6. Invalid SVG/XSS logo payload',
    auth: { uid: 'userA', token: { email_verified: true } },
    op: 'create',
    path: 'users/userA/settings/brand',
    data: { ownerId: 'userA', logo: 'data:image/svg+xml;base64,PHN2Zz4=', updatedAt: 'REQUEST_TIME' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '7. Path ID poisoning (>128 chars)',
    auth: { uid: 'userA', token: { email_verified: true } },
    op: 'create',
    path: `users/userA/clients/${'a'.repeat(129)}`,
    data: { ownerId: 'userA', person: 'Ana', company: 'Loja', createdAt: 'REQUEST_TIME', updatedAt: 'REQUEST_TIME' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '8. Orphaned MonthlyRecord without parent client',
    auth: { uid: 'userA', token: { email_verified: true } },
    op: 'create',
    path: 'users/userA/clients/nonexistent/records/2026-11',
    data: {
      ownerId: 'userA', clientId: 'nonexistent', month: '2026-11',
      investment: 1000, sales: 10, ticket: 200, cost: 50,
      baseline: null, interactions: null, routes: null, calls: null, messages: null,
      createdAt: 'REQUEST_TIME', updatedAt: 'REQUEST_TIME',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '9. Immutable field tampering on MonthlyRecord update',
    auth: { uid: 'userA', token: { email_verified: true } },
    op: 'update',
    path: 'users/userA/clients/c1/records/2026-11',
    data: { clientId: 'c2', updatedAt: 'REQUEST_TIME' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '10. Forged timestamp != request.time',
    auth: { uid: 'userA', token: { email_verified: true } },
    op: 'create',
    path: 'users/userA/clients/c1',
    data: { ownerId: 'userA', person: 'Ana', company: 'Loja', createdAt: '2020-01-01T00:00:00Z', updatedAt: 'REQUEST_TIME' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '11. Invalid investment <= 0 / fractional sales',
    auth: { uid: 'userA', token: { email_verified: true } },
    op: 'create',
    path: 'users/userA/clients/c1/records/2026-11',
    data: {
      ownerId: 'userA', clientId: 'c1', month: '2026-11',
      investment: 0, sales: 1.5, ticket: 200, cost: 50,
      baseline: null, interactions: null, routes: null, calls: null, messages: null,
      createdAt: 'REQUEST_TIME', updatedAt: 'REQUEST_TIME',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '12. Unauthorized cross-user list query',
    auth: { uid: 'userA', token: { email_verified: true } },
    op: 'list',
    path: 'users/userB/clients',
    expected: 'PERMISSION_DENIED',
  },
];

export function loadRulesSource() {
  return fs.readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8');
}
