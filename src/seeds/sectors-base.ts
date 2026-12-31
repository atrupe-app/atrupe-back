import { SectorNature, SectorSaleUnit } from '@prisma/client';

/**
 * Os setores que toda empresa recebe. Cada um já nasce com o jeito de vender
 * (Maicol, 31/12/2026): a hora das pessoas ou a produção do equipamento,
 * nunca os dois. Antes todos nasciam "por hora", e a composição oferecia mão
 * de obra de todos. O administrativo não vende: só entra no custo dos outros.
 */
export const BASE_SECTORS: {
  name: string;
  icon: string;
  kind: string;
  isProductionStage: boolean;
  isSystem: boolean;
  nature: SectorNature;
  saleUnit: SectorSaleUnit;
}[] = [
  {
    name: 'Administração',
    icon: 'device-desktop-analytics',
    kind: 'ADMINISTRATIVE',
    isProductionStage: false,
    isSystem: false,
    nature: 'ADMINISTRATIVE',
    saleUnit: 'HOUR',
  },
  {
    name: 'Comercial',
    icon: 'heart-handshake',
    kind: 'ADMINISTRATIVE',
    isProductionStage: false,
    isSystem: false,
    nature: 'ADMINISTRATIVE',
    saleUnit: 'HOUR',
  },
  {
    name: 'Almoxarifado',
    icon: 'wallpaper',
    kind: 'PRODUCTION',
    isProductionStage: true,
    isSystem: false,
    nature: 'ADMINISTRATIVE',
    saleUnit: 'HOUR',
  },
  {
    name: 'CNC',
    icon: 'cnc',
    kind: 'PRODUCTION',
    isProductionStage: true,
    isSystem: false,
    nature: 'PRODUCTIVE',
    saleUnit: 'MACHINE_HOUR',
  },
  {
    name: 'Confecção',
    icon: 'shirt',
    kind: 'PRODUCTION',
    isProductionStage: true,
    isSystem: false,
    nature: 'PRODUCTIVE',
    saleUnit: 'HOUR',
  },
  {
    name: 'Criação',
    icon: 'bulb',
    kind: 'PRODUCTION',
    isProductionStage: true,
    isSystem: false,
    nature: 'PRODUCTIVE',
    saleUnit: 'HOUR',
  },
  {
    name: 'Frota',
    icon: 'truck',
    kind: 'PRODUCTION',
    isProductionStage: true,
    isSystem: false,
    nature: 'PRODUCTIVE',
    saleUnit: 'KM',
  },
  {
    name: 'Gráfica Rápida',
    icon: 'printer',
    kind: 'PRODUCTION',
    isProductionStage: true,
    isSystem: false,
    nature: 'PRODUCTIVE',
    saleUnit: 'UN',
  },
  {
    name: 'Impressão',
    icon: 'print',
    kind: 'PRODUCTION',
    isProductionStage: true,
    isSystem: false,
    nature: 'PRODUCTIVE',
    saleUnit: 'M2',
  },
  {
    name: 'Instalação',
    icon: 'track',
    kind: 'PRODUCTION',
    isProductionStage: true,
    isSystem: false,
    nature: 'PRODUCTIVE',
    saleUnit: 'HOUR',
  },
  {
    name: 'Locação de Painéis',
    icon: 'presentation-analytics',
    kind: 'PRODUCTION',
    isProductionStage: true,
    isSystem: false,
    nature: 'PRODUCTIVE',
    saleUnit: 'UN',
  },
  {
    name: 'Marcenaria',
    icon: 'hacksaw',
    kind: 'PRODUCTION',
    isProductionStage: true,
    isSystem: false,
    nature: 'PRODUCTIVE',
    saleUnit: 'HOUR',
  },
  {
    name: 'Pintura',
    icon: 'painting',
    kind: 'PRODUCTION',
    isProductionStage: true,
    isSystem: false,
    nature: 'PRODUCTIVE',
    saleUnit: 'HOUR',
  },
  {
    name: 'Produção',
    icon: 'settings-cog',
    kind: 'PRODUCTION',
    isProductionStage: true,
    isSystem: false,
    nature: 'PRODUCTIVE',
    saleUnit: 'HOUR',
  },
  {
    name: 'Serigrafia',
    icon: 'screen-printing',
    kind: 'PRODUCTION',
    isProductionStage: true,
    isSystem: false,
    nature: 'PRODUCTIVE',
    saleUnit: 'HOUR',
  },
  {
    name: 'Serralheria',
    icon: 'metalwork',
    kind: 'PRODUCTION',
    isProductionStage: true,
    isSystem: false,
    nature: 'PRODUCTIVE',
    saleUnit: 'HOUR',
  },
];
