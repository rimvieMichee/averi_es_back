import { IsEmail, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class LoginDto {
  @IsEmail() @MaxLength(254) email!: string;
  @IsString() @MinLength(1) @MaxLength(200) password!: string;
}

export class ChangePasswordDto {
  @IsString() @MinLength(1) @MaxLength(200) currentPassword!: string;
  @IsString() @MinLength(1) @MaxLength(200) newPassword!: string;
}

export class SwitchCompanyDto {
  @IsUUID() companyId!: string;
}

export class ForgotPasswordDto {
  @IsEmail() @MaxLength(254) email!: string;
}

export class ResetPasswordDto {
  @IsString() @MinLength(20) @MaxLength(200) token!: string;
  @IsString() @MinLength(1) @MaxLength(200) newPassword!: string;
}

export class AcceptInvitationDto {
  @IsString() @MinLength(20) @MaxLength(200) token!: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(100) firstName?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(100) lastName?: string;
  // ========== Requis pour un nouveau compte ; ignoré si le compte existe déjà ==========
  @IsOptional() @IsString() @MaxLength(200) password?: string;
}
