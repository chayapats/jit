import { AppError } from '../../errors';
import { canonical, digest } from '../../s15/conversation/validation';
import type { CodexAccount } from '../harness/account';
import { captureS16LedgerSet, type S16LedgerSetOptions } from './ledger-set';
import { s16LedgerSetManifestHash, verifyS16LedgerSet } from './verify-ledger-set';

/** Retain independently in protected maintenance custody. Neither field is an authorization. */
export interface HarnessReceipt { capturedAt: number; manifestSha256: string; bindingSha256: string }

/** The caller holds the installation lease and supplies the executing package digest and exact selected handles. */
export function harnessRecovery(options: Omit<S16LedgerSetOptions, 'resume' | 'verifyOnly'>, account: CodexAccount | undefined,
  packageSha256: string) {
  const readers = options.sources.map(({ name, reader }) => ({ name, reader }));
  if (!/^[a-f0-9]{64}$/.test(packageSha256) || !readers.some(row => row.name === 'harness-budget.sqlite'))
    throw new AppError('s16_ops_inventory_changed', 409);
  function binding() {
    options.guard();
    const view = account?.view();
    let reference = null;
    if (view?.state === 'connected' && account) {
      const { instanceId, revision, userId, accountId } = account.connection();
      reference = { instanceId, revision, userId, accountId };
    }
    return digest(canonical({ contract: 'h16-recovery/v1', packageSha256, readers, reference,
      state: view?.state ?? null, revision: view?.revision ?? null, native: 'ephemeral_no_resume' }));
  }
  function fence(expected: string) {
    return () => { if (binding() !== expected) throw new AppError('s16_ops_inventory_changed', 409); };
  }
  return {
    capture(resume?: HarnessReceipt): HarnessReceipt {
      const bindingSha256 = binding(), guard = fence(bindingSha256);
      if (resume) fence(resume.bindingSha256)();
      const manifest = captureS16LedgerSet({ ...options, guard, ...(resume ? { resume: true, now: () => resume.capturedAt, expectedManifestSha256: resume.manifestSha256 } : {}) });
      guard();
      const manifestSha256 = s16LedgerSetManifestHash(manifest);
      if (resume && resume.manifestSha256 !== manifestSha256) throw new AppError('s16_ops_inventory_changed', 409);
      return Object.freeze({ capturedAt: manifest.capturedAt, bindingSha256, manifestSha256 });
    },
    /** Recheck at preparation and again immediately before activation. Never admit a historical authority image. */
    assertCurrent(receipt: HarnessReceipt): void {
      const guard = fence(receipt.bindingSha256);
      guard();
      const manifest = verifyS16LedgerSet({ ...options, readers, manifestSha256: receipt.manifestSha256 });
      if (receipt.capturedAt !== manifest.capturedAt) throw new AppError('s16_ops_inventory_changed', 409);
      const current = captureS16LedgerSet({ ...options, guard, now: () => manifest.capturedAt, resume: true, verifyOnly: true });
      if (s16LedgerSetManifestHash(current) !== receipt.manifestSha256) throw new AppError('s16_ops_inventory_changed', 409);
      guard();
    },
  };
}
