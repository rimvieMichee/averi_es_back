import { Injectable, Logger } from '@nestjs/common';

// ========== Port d'envoi d'e-mails. Implémentation de développement : journalisation locale uniquement ==========
// ========== TODO phase 9 : fournisseur transactionnel réel (SMTP / API) ==========
@Injectable()
export class MailService {
  private readonly logger = new Logger('Mail');

  async send(to: string, subject: string, body: string): Promise<void> {
    if (process.env.NODE_ENV === 'production') {
      this.logger.warn(`Aucun fournisseur d'e-mail configuré : message "${subject}" non envoyé`);
      return;
    }
    if (process.env.NODE_ENV !== 'test') this.logger.log(`[DEV] à ${to} | ${subject}\n${body}`);
  }
}
