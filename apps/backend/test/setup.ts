// reflect-metadata обязан загрузиться ПЕРЕД импортом entity-классов:
// декораторы TypeORM (@Column без явного type) читают design:type-метаданные,
// которые эмитит emitDecoratorMetadata (см. apps/backend/tsconfig.json).
import 'reflect-metadata';