import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { AuthContext } from '../common/auth-context.js';
import { Ctx, RequirePermissions } from '../common/decorators/index.js';
import { PERMISSIONS as P } from '../common/permissions.js';
import { ContractsService } from './contracts.service.js';
import { ContractListQuery, CreateContractDto, RenewContractDto, TerminateContractDto, UpdateContractDto } from './dto/contract.dto.js';

@Controller()
export class ContractsController {
  constructor(private readonly contracts: ContractsService) {}

  @RequirePermissions(P.CONTRACTS_READ) @Get('contracts')
  list(@Ctx() c: AuthContext, @Query() q: ContractListQuery) { return this.contracts.list(c, q); }
  @RequirePermissions(P.CONTRACTS_READ) @Get('contracts/:id')
  get(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.contracts.get(c, id); }
  @RequirePermissions(P.CONTRACTS_READ) @Get('employees/:id/contracts')
  forEmployee(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.contracts.forEmployee(c, id); }

  @RequirePermissions(P.CONTRACTS_MANAGE) @Post('employees/:id/contracts')
  create(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: CreateContractDto) { return this.contracts.create(c, id, d); }
  @RequirePermissions(P.CONTRACTS_MANAGE) @Patch('contracts/:id')
  update(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateContractDto) { return this.contracts.update(c, id, d); }
  @RequirePermissions(P.CONTRACTS_MANAGE) @Post('contracts/:id/activate')
  activate(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.contracts.activate(c, id); }
  @RequirePermissions(P.CONTRACTS_MANAGE) @Post('contracts/:id/renew')
  renew(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: RenewContractDto) { return this.contracts.renew(c, id, d); }
  @RequirePermissions(P.CONTRACTS_MANAGE) @Post('contracts/:id/terminate')
  terminate(@Ctx() c: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() d: TerminateContractDto) { return this.contracts.terminate(c, id, d); }
}
