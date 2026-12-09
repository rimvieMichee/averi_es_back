import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEmail, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import type { AuthContext } from '../common/auth-context.js';
import { Ctx, RequirePermissions } from '../common/decorators/index.js';
import { PageQuery } from '../common/pagination/page.js';
import { PERMISSIONS as P } from '../common/permissions.js';
import { UsersService } from './users.service.js';

class InviteUserDto {
  @IsEmail() email!: string;
  @IsString() @MinLength(1) @MaxLength(100) firstName!: string;
  @IsString() @MinLength(1) @MaxLength(100) lastName!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @IsString({ each: true }) roleCodes!: string[];
  // ========== Fourni : le compte est créé tout de suite, à changer à la première connexion. Absent : invitation par e-mail ==========
  @IsOptional() @IsString() @MinLength(8) @MaxLength(200) temporaryPassword?: string;
  // ========== Fiche employé à relier au compte (obligatoire avec le rôle Employé) ==========
  @IsOptional() @IsUUID() employeeId?: string;
}
class LinkEmployeeDto { @IsUUID() employeeId!: string }
class RolesDto { @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @IsString({ each: true }) roleCodes!: string[] }
class PermissionsDto { @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) permissions!: string[] }

// ========== TR-01 : utilisateurs et rôles de l'entreprise (administrateur) ==========
@RequirePermissions(P.USERS_MANAGE)
@Controller()
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('users') list(@Ctx() c: AuthContext, @Query() q: PageQuery) { return this.users.list(c, q); }
  @Get('users/linkable-employees') linkable(@Ctx() c: AuthContext) { return this.users.linkableEmployees(c); }
  @Post('users/invite') invite(@Ctx() c: AuthContext, @Body() d: InviteUserDto) { return this.users.invite(c, d); }
  @HttpCode(200) @Post('users/:membershipId/link-employee') link(@Ctx() c: AuthContext, @Param('membershipId', ParseUUIDPipe) id: string, @Body() d: LinkEmployeeDto) { return this.users.linkEmployee(c, id, d.employeeId); }
  @Put('users/:membershipId/roles') roles(@Ctx() c: AuthContext, @Param('membershipId', ParseUUIDPipe) id: string, @Body() d: RolesDto) { return this.users.setRoles(c, id, d.roleCodes); }
  @HttpCode(200) @Post('users/:membershipId/deactivate') deactivate(@Ctx() c: AuthContext, @Param('membershipId', ParseUUIDPipe) id: string) { return this.users.setStatus(c, id, 'SUSPENDED'); }
  @HttpCode(200) @Post('users/:membershipId/reactivate') reactivate(@Ctx() c: AuthContext, @Param('membershipId', ParseUUIDPipe) id: string) { return this.users.setStatus(c, id, 'ACTIVE'); }
  @HttpCode(200) @Post('users/:membershipId/revoke-sessions') revoke(@Ctx() c: AuthContext, @Param('membershipId', ParseUUIDPipe) id: string) { return this.users.revokeSessions(c, id); }

  @Get('roles') roleList(@Ctx() c: AuthContext) { return this.users.roles(c); }
  @Get('permissions') catalog() { return this.users.catalog(); }
  @Put('roles/:id/permissions') setPerms(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: PermissionsDto) { return this.users.setRolePermissions(c, id, d.permissions); }
}
