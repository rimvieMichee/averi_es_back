import { BadRequestException } from '@nestjs/common';
import { PasswordService } from './password.service.js';

describe('PasswordService', () => {
  const svc = new PasswordService();

  it('hache en argon2id et vérifie', async () => {
    const h = await svc.hash('Correct#Horse-2026');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(await svc.verify(h, 'Correct#Horse-2026')).toBe(true);
    expect(await svc.verify(h, 'autre')).toBe(false);
  });

  it('refuse sans hash (compte inexistant) sans lever d\'erreur', async () => {
    expect(await svc.verify(null, 'x')).toBe(false);
  });

  it.each(['court1A!', 'tousenminuscules', 'MAJUSCULESETCHIFFRES123'])('refuse le mot de passe faible %s', (p) => {
    expect(() => svc.assertStrong(p)).toThrow(BadRequestException);
  });

  it('accepte un mot de passe conforme', () => {
    expect(() => svc.assertStrong('Solide#Averi-2026')).not.toThrow();
  });
});
