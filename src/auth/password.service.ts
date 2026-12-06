import { BadRequestException, Injectable } from '@nestjs/common';
import argon2 from 'argon2';

@Injectable()
export class PasswordService {
  // ========== Hash factice pour égaliser le temps de réponse quand l'utilisateur n'existe pas ==========
  private dummyHash?: Promise<string>;

  hash(plain: string): Promise<string> {
    return argon2.hash(plain, { type: argon2.argon2id });
  }

  async verify(hash: string | null | undefined, plain: string): Promise<boolean> {
    if (!hash) {
      this.dummyHash ??= argon2.hash('dummy-password-for-timing', { type: argon2.argon2id });
      await argon2.verify(await this.dummyHash, plain).catch(() => false);
      return false;
    }
    return argon2.verify(hash, plain).catch(() => false);
  }

  // ========== Politique : 12 caractères minimum et au moins 3 classes parmi minuscule, majuscule, chiffre, symbole ==========
  assertStrong(plain: string): void {
    const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(plain)).length;
    if (plain.length < 12 || classes < 3) {
      throw new BadRequestException({
        code: 'WEAK_PASSWORD',
        message: 'Le mot de passe doit contenir au moins 12 caractères et 3 types parmi minuscule, majuscule, chiffre, symbole.',
      });
    }
  }
}
