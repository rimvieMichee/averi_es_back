import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { PageQuery } from '../common/pagination/page.js';

export class MeetingSettingsDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(6) weekday!: number;
  @IsOptional() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) time?: string;
}

export class ReportItemDto {
  @IsString() @MinLength(1) @MaxLength(150) title!: string;
  @IsString() @MinLength(1) @MaxLength(3000) detail!: string;
}

export class MeetingReportDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => ReportItemDto) activities!: ReportItemDto[];
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => ReportItemDto) plans!: ReportItemDto[];
}

// ========== Brouillon : saisie partielle acceptée (champs vides, listes vides) ==========
export class DraftItemDto {
  @IsString() @MaxLength(150) title!: string;
  @IsString() @MaxLength(3000) detail!: string;
}

export class MeetingDraftDto {
  @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => DraftItemDto) activities!: DraftItemDto[];
  @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => DraftItemDto) plans!: DraftItemDto[];
}

// ========== Séances d'un mois (par défaut : le mois en cours) ==========
export class SessionsQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(2000) @Max(2100) year?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(12) month?: number;
}

export class ParticipationListQuery extends PageQuery {
  @IsOptional() @IsUUID() meetingId?: string;
}
