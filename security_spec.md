# Security Specification — Painel de ROI

## 1. Data Invariants
1. **User Isolation & Email Verification**: Every document under `/users/{userId}` (including `settings`, `clients`, and `records`) can only be read or written by the authenticated user whose `request.auth.uid == userId` and `request.auth.token.email_verified == true`.
2. **Ownership Integrity**: Every document (`UserAccount`, `BrandSettings`, `ClientProfile`, `MonthlyRecord`) carries an immutable `uid` or `ownerId` matching `request.auth.uid`.
3. **Referential Integrity**: A `MonthlyRecord` under `/users/{userId}/clients/{clientId}/records/{recordId}` cannot exist without a valid parent `ClientProfile` at `/users/{userId}/clients/{clientId}` owned by `request.auth.uid`, and its `clientId` and `month` fields must match the path variables `clientId` and `recordId` respectively.
4. **Strict Schema & Bounds**:
   - No ghost/extra fields are allowed on create or update (`keys().hasAll(...) && keys().hasOnly(...)` + `affectedKeys().hasOnly(...)`).
   - All string IDs match `^[a-zA-Z0-9_-]+$` and `size() <= 128`.
   - `person` and `company` are non-empty strings up to 100 chars.
   - `logo` is either `""` or a base64 `png|jpeg|webp` data URL up to 950,000 bytes.
   - `month` matches `^[1-9][0-9]{3}-(0[1-9]|1[0-2])$`.
   - Numeric bounds: `investment > 0 && <= 1e9`, `sales` is an integer `0..1e9`, `ticket` and `cost` are numbers `0..1e9`, optional metrics (`baseline`, `interactions`, `routes`, `calls`, `messages`) are `null` or integers `0..1e9`.
5. **Temporal Integrity**: `createdAt` must equal `request.time` on create and remain immutable on update; `updatedAt` must equal `request.time` on create and update.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated Write**: Creating a `ClientProfile` without `request.auth`.
2. **Unverified Email Write**: Creating a `ClientProfile` with `email_verified: false`.
3. **Cross-Tenant Read/Write (IDOR)**: User A attempting to read or write `/users/{userB}/clients/{clientId}`.
4. **Owner Spoofing**: User A creating a `ClientProfile` under `/users/{userA}/clients/{id}` with `ownerId: userB`.
5. **Ghost/Shadow Field Injection**: Creating or updating a `ClientProfile` with extra field `isAdmin: true`.
6. **Oversized Logo (Denial of Wallet)**: Writing `BrandSettings` with `logo` string > 950,000 chars or an `svg+xml` data URL (`data:image/svg+xml;base64,...`).
7. **Invalid Path ID Poisoning**: Creating a client with `clientId` > 128 chars or containing invalid characters (`../hack`).
8. **Orphaned MonthlyRecord**: Creating a `MonthlyRecord` under a non-existent `clientId` or with mismatched `clientId` field.
9. **Client/Owner Mutation on Update**: Updating a `MonthlyRecord` to change `ownerId`, `clientId`, or `month`.
10. **Forged Timestamps**: Creating or updating a `ClientProfile` with a backdated `createdAt` or client-supplied `updatedAt != request.time`.
11. **Invalid Numeric/Formula Poisoning**: Creating a `MonthlyRecord` with `investment: 0` or negative `investment: -100` or fractional `sales: 1.5`.
12. **Blanket List Query Scraping**: Executing `collectionGroup` or listing another user's `/users/{userB}/clients` without `ownerId == request.auth.uid`.
