import type express from 'express';
import type { StaffAuthStore, StaffPortalRole, StaffSessionInfo } from '../staffAuth';

export type StaffAuthenticatedRequest = express.Request & {
  staffSession?: StaffSessionInfo;
};

export function extractBearerToken(req: express.Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice('Bearer '.length).trim() || null;
}

export function optionalStaff(staffAuth: StaffAuthStore) {
  return (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    const token = extractBearerToken(req);
    const session = staffAuth.verifyBearerToken(token);
    if (session) {
      (req as StaffAuthenticatedRequest).staffSession = session;
    }
    next();
  };
}

export function requireStaff(staffAuth: StaffAuthStore, roles?: StaffPortalRole[]) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const token = extractBearerToken(req);
    const session = staffAuth.verifyBearerToken(token);
    if (!session) {
      return res
        .status(401)
        .json({ error: 'Sesi staf tidak valid atau sudah berakhir. Silakan login kembali.' });
    }
    if (roles && !roles.includes(session.role)) {
      return res
        .status(403)
        .json({ error: 'Akses ditolak. Peran akun Anda tidak memiliki izin untuk aksi ini.' });
    }
    (req as StaffAuthenticatedRequest).staffSession = session;
    next();
  };
}
