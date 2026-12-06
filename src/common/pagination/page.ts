import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

// ========== Pagination serveur standard : page, pageSize (max 100), tri ==========
export class PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  pageSize: number = 20;

  @IsOptional() @IsString()
  search?: string;
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  filters: Record<string, unknown>;
}

export function paged<T>(items: T[], total: number, q: PageQuery, filters: Record<string, unknown> = {}): Paged<T> {
  return { items, total, page: q.page, pageSize: q.pageSize, filters };
}
