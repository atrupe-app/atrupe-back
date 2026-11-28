import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { HasAnyPermission } from '../../auth/abac/has-any-permission.decorator';
import { PermissionsGuard } from '../../auth/abac/permissions.guard';
import { JwtAuthGuard } from '../../auth/guards/jwt.guard';
import { FeatureGuard } from '../../plan/guards/feature.guard';
import { RequiresFeature } from '../../plan/decorators/requires-feature.decorator';
import {
  DirectFileDto,
  UploadLinkDto,
} from '../../production/dto/production-task.dto';
import { ATTACHMENT_MAX_BYTES } from '../../production/production-task.service';
import {
  FinancialFilesService,
  FinancialKind,
} from './financial-files.service';

const fileUpload = FileInterceptor('file', {
  storage: memoryStorage(),
  limits: { fileSize: ATTACHMENT_MAX_BYTES + 5 * 1024 * 1024, files: 1 },
});

enum Kind {
  payable = 'payable',
  receivable = 'receivable',
}
const KindPipe = new ParseEnumPipe(Kind);
const Id = new ParseUUIDPipe();

const VIEW = [
  { action: 'view', resource: 'financial:payable' },
  { action: 'view', resource: 'financial:receivable' },
  { action: 'view', resource: 'financial:flow' },
];
const EDIT = [
  { action: 'edit', resource: 'financial:payable' },
  { action: 'edit', resource: 'financial:receivable' },
  { action: 'edit', resource: 'financial:flow' },
];

/**
 * Os arquivos do financeiro (ARQ-1): do LITE em diante, com a chave do
 * Controle de caixa, que é a do financeiro do LITE. Vê quem vê o
 * financeiro; acrescenta e apaga quem edita.
 */
@ApiTags('Financeiro › arquivos')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, FeatureGuard)
@RequiresFeature('cash_control')
@Controller('financial/file')
export class FinancialFilesController {
  constructor(private readonly files: FinancialFilesService) {}

  @Get(':kind/:id')
  @HasAnyPermission(...VIEW)
  @ApiOperation({ summary: 'Os arquivos do lançamento, com o espaço usado' })
  list(
    @Req() req,
    @Param('kind', KindPipe) kind: FinancialKind,
    @Param('id', Id) id: string,
  ) {
    return this.files.list(req.user, kind, id);
  }

  @Post(':kind/:id')
  @HasAnyPermission(...EDIT)
  @UseInterceptors(fileUpload)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Acrescenta um arquivo pelo servidor (até 20 MB)' })
  add(
    @Req() req,
    @Param('kind', KindPipe) kind: FinancialKind,
    @Param('id', Id) id: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.files.add(req.user, kind, id, file);
  }

  @Post(':kind/:id/upload-link')
  @HasAnyPermission(...EDIT)
  @ApiOperation({ summary: 'O link para enviar direto ao armazenamento' })
  uploadLink(
    @Req() req,
    @Param('kind', KindPipe) kind: FinancialKind,
    @Param('id', Id) id: string,
    @Body() dto: UploadLinkDto,
  ) {
    return this.files.uploadLink(req.user, kind, id, dto);
  }

  @Post(':kind/:id/direct')
  @HasAnyPermission(...EDIT)
  @ApiOperation({ summary: 'Registra o arquivo enviado direto' })
  addDirect(
    @Req() req,
    @Param('kind', KindPipe) kind: FinancialKind,
    @Param('id', Id) id: string,
    @Body() dto: DirectFileDto,
  ) {
    return this.files.addDirect(req.user, kind, id, dto);
  }

  @Delete(':kind/:id/:fileId')
  @HasAnyPermission(...EDIT)
  @ApiOperation({ summary: 'Apaga um arquivo do lançamento' })
  remove(
    @Req() req,
    @Param('kind', KindPipe) kind: FinancialKind,
    @Param('id', Id) id: string,
    @Param('fileId', Id) fileId: string,
  ) {
    return this.files.remove(req.user, kind, id, fileId);
  }
}
