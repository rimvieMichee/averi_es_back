import type { INestApplication } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import type { OpenAPIObject } from '@nestjs/swagger';
import { ANY_PERMISSIONS_KEY, AUTHENTICATED_ONLY, IS_PUBLIC, PERMISSIONS_KEY, PLATFORM_ONLY } from '../common/decorators/index.js';
import { IDEMPOTENT_OPS, OPS, TAGS, UPLOAD_OPS } from './api-catalog.js';

type Op = Record<string, any>;

// ========== Accès requis, lu directement sur les décorateurs réels des contrôleurs (jamais saisi à la main) ==========
function accessOf(app: INestApplication, operationId: string): { text: string; isPublic: boolean } {
  const [ctrl, method] = operationId.split('_');
  for (const mod of app.get(ModulesContainer).values()) {
    for (const wrapper of mod.controllers.values()) {
      if (wrapper.metatype?.name !== ctrl) continue;
      const handler = (wrapper.metatype.prototype as Record<string, unknown>)[method!] as object | undefined;
      if (!handler) continue;
      const get = (k: string) => Reflect.getMetadata(k, handler) ?? Reflect.getMetadata(k, wrapper.metatype!);
      if (get(IS_PUBLIC)) return { text: '**Accès** : route publique.', isPublic: true };
      if (get(PLATFORM_ONLY)) return { text: '**Accès** : Super Admin uniquement.', isPublic: false };
      const all = (get(PERMISSIONS_KEY) as string[] | undefined) ?? [];
      const any = (get(ANY_PERMISSIONS_KEY) as string[] | undefined) ?? [];
      if (all.length) return { text: `**Accès** : entreprise sélectionnée + permission${all.length > 1 ? 's (toutes)' : ''} \`${all.join('`, `')}\`.`, isPublic: false };
      if (any.length) return { text: `**Accès** : entreprise sélectionnée + au moins une permission parmi \`${any.join('`, `')}\`.`, isPublic: false };
      if (get(AUTHENTICATED_ONLY)) return { text: '**Accès** : tout utilisateur connecté.', isPublic: false };
    }
  }
  return { text: '', isPublic: false };
}

const ERR = (description: string) => ({ description, content: { 'application/json': { schema: { $ref: '#/components/schemas/ErreurApi' } } } });

// ========== Enrichit le document OpenAPI : étiquettes, résumés, droits, erreurs, en-têtes, multipart ==========
export function enrichSwagger(app: INestApplication, doc: OpenAPIObject): OpenAPIObject {
  doc.tags = TAGS;
  doc.components ??= {};
  doc.components.schemas = {
    ...doc.components.schemas,
    ErreurApi: {
      type: 'object',
      description: 'Format d\'erreur unique de l\'API.',
      required: ['statusCode', 'code', 'message', 'requestId', 'timestamp'],
      properties: {
        statusCode: { type: 'integer', example: 409 },
        code: { type: 'string', example: 'AMOUNT_EXCEEDS_BALANCE', description: 'Code métier stable, utilisable côté client.' },
        message: { type: 'string', example: 'Montant supérieur au solde restant (55000)' },
        details: { description: 'Détails de validation (liste de messages) le cas échéant.' },
        requestId: { type: 'string', format: 'uuid', description: 'Identifiant à communiquer au support (en-tête X-Request-Id).' },
        timestamp: { type: 'string', format: 'date-time' },
      },
    },
    PageResultat: {
      type: 'object',
      description: 'Enveloppe de toute liste paginée côté serveur (paramètres `page`, `pageSize` ≤ 100, `search`).',
      properties: { items: { type: 'array', items: {} }, total: { type: 'integer' }, page: { type: 'integer' }, pageSize: { type: 'integer' }, filters: { type: 'object' } },
    },
  };

  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [verb, raw] of Object.entries(item as Record<string, Op>)) {
      const op = raw;
      const meta = OPS[op['operationId'] as string];
      if (!meta) continue;
      const access = accessOf(app, op['operationId'] as string);
      op['tags'] = [meta.tag];
      op['summary'] = meta.summary;
      op['description'] = [meta.description, access.text].filter(Boolean).join('\n\n');
      const responses: Record<string, unknown> = { ...(op['responses'] as object) };
      responses['400'] = ERR('Requête invalide (validation : champs inconnus ou mal formés).');
      if (!access.isPublic) {
        responses['401'] = ERR('Non authentifié ou session expirée (utiliser POST /auth/refresh).');
        responses['403'] = ERR('Permission insuffisante, jeton CSRF manquant, ou entreprise suspendue/abonnement expiré (écritures refusées).');
      }
      if (/\{/.test(path)) responses['404'] = ERR('Ressource introuvable — ou appartenant à une autre entreprise (jamais de fuite d\'existence).');
      if (verb !== 'get') responses['409'] = ERR('Conflit métier (état invalide, doublon, règle de gestion). Voir le champ `code`.');
      op['responses'] = responses;
      if (!access.isPublic) op['security'] = [{ averi_at: [] }];

      if (IDEMPOTENT_OPS.has(op['operationId'] as string)) {
        op['parameters'] = [...((op['parameters'] as unknown[]) ?? []), { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', minLength: 8, maxLength: 100 }, description: 'Clé unique générée par le client (UUID). Rejouer la même requête avec la même clé ne crée jamais de doublon.', example: '3f9c2e0e-6b1d-4c7a-9a52-0e8f7d1b2c44' }];
      }
      if (op['operationId'] in UPLOAD_OPS || UPLOAD_OPS[op['operationId'] as string]) {
        op['requestBody'] = { required: true, content: { 'multipart/form-data': { schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary', description: `Fichier (${UPLOAD_OPS[op['operationId'] as string]}) : PDF, PNG ou JPEG, 10 Mo maximum.` }, category: { type: 'string', example: 'CONTRACT' }, title: { type: 'string' }, isSensitive: { type: 'boolean' }, isPublished: { type: 'boolean' }, expiresAt: { type: 'string', format: 'date' } } } } } };
      }
    }
  }

  // ========== Exemples de corps pour les opérations clés ==========
  const example = (id: string, value: unknown) => {
    for (const item of Object.values(doc.paths)) for (const op of Object.values(item as Record<string, Op>)) {
      if (op['operationId'] === id && op['requestBody']?.content?.['application/json']) op['requestBody'].content['application/json'].example = value;
    }
  };
  example('AuthController_login', { email: 'paie@alpha.test', password: '••••••••••••' });
  example('PaymentsController_create', { method: 'BANK_TRANSFER', reference: 'VIR-2026-001', paidAt: '2026-12-05', allocations: [{ payrollId: '00000000-0000-0000-0000-000000000000', amount: '40000' }] });
  example('PayrollController_create', { year: 2026, month: 11 });
  example('PayrollController_reject', { comment: 'Erreur sur les primes de novembre' });
  example('PayrollController_setVariables', { items: [{ employeeId: '00000000-0000-0000-0000-000000000000', componentId: '00000000-0000-0000-0000-000000000000', amount: '50000', note: 'Prime de novembre' }] });
  example('EmployeesController_create', { firstName: 'Awa', lastName: 'Traoré', hireDate: '2026-01-05', email: 'awa@exemple.test', assignment: { establishmentId: '…', departmentId: '…', positionId: '…' }, contract: { contractType: 'CDI', startDate: '2026-01-05', status: 'ACTIVE' } });
  example('MeController_request', { field: 'phone', proposedValue: '+22670000000', reason: 'Nouveau numéro' });
  return doc;
}
