/**
 * @file usbVendors.ts
 * @brief Known USB storage bridge/controller vendor lookup table extracted from nativeDriveEngine.ts.
 * @license Apache-2.0
 */

export const KNOWN_USB_STORAGE_VENDORS: Record<number, { name: string; controller: string; typicalBus: string }> = {
  0x0781: { name: 'SanDisk / Western Digital', controller: 'SanDisk In-House NVMe/USB Controller', typicalBus: 'USB 3.2 Gen2 (10 Gbps) UASP' },
  0x1058: { name: 'Western Digital Technologies', controller: 'WD In-House Controller', typicalBus: 'USB 3.2 Gen1 (5 Gbps) / SATA Bridge' },
  0x04e8: { name: 'Samsung Electronics', controller: 'Samsung Pablo / Elpis Bridge', typicalBus: 'USB 3.2 Gen2 (10 Gbps) NVMe UASP' },
  0x0951: { name: 'Kingston Technology', controller: 'Phison PS2251 / Silicon Motion', typicalBus: 'USB 3.2 Gen1 (5 Gbps)' },
  0x2646: { name: 'Kingston Digital', controller: 'Phison / InnoGrit Controller', typicalBus: 'USB 3.2 Gen2 (10 Gbps) UASP' },
  0x13fe: { name: 'Phison Electronics', controller: 'Phison PS5013-E13 / PS5018 Native', typicalBus: 'USB 3.2 Gen2 UASP 10Gbps' },
  0x174c: { name: 'ASMedia Technology Inc.', controller: 'ASMedia ASM2362 / ASM2364 / ASM2464 USB4', typicalBus: 'USB4 / USB 3.2 Gen2x2 UASP' },
  0x0bda: { name: 'Realtek Semiconductor', controller: 'Realtek RTL9210B / RTL9220 NVMe/SATA Bridge', typicalBus: 'USB 3.2 Gen2x2 (20 Gbps) UASP' },
  0x152d: { name: 'JMicron Technology Corp.', controller: 'JMicron JMS583 / JMS586 USB-to-PCIe Bridge', typicalBus: 'USB 3.2 Gen2x2 UASP' },
  0x0bc2: { name: 'Seagate Technology', controller: 'Seagate Expansion USB Controller', typicalBus: 'USB 3.0 SATA III Bridge' },
  0x0480: { name: 'Toshiba / Kioxia', controller: 'Kioxia BiCS FLASH Controller', typicalBus: 'USB 3.2 Gen1 (5 Gbps)' },
  0x0930: { name: 'Toshiba / Kioxia Corp.', controller: 'Kioxia USB Storage Controller', typicalBus: 'USB 3.2 Gen1 (5 Gbps)' },
  0x05dc: { name: 'Lexar Media, Inc.', controller: 'Lexar / Longsys USB Storage Engine', typicalBus: 'USB 3.2 Gen2 (10 Gbps) UASP' },
  0x21c4: { name: 'Longsys / Lexar', controller: 'Longsys UASP Bridge', typicalBus: 'USB 3.2 Gen2 UASP' },
  0x346d: { name: 'Lexar / YMTC Ecosystem', controller: 'High-Speed USB3/UASP Bridge', typicalBus: 'USB 3.2 Gen2 UASP' },
  0x8564: { name: 'Transcend Information, Inc.', controller: 'Transcend High-Speed Controller', typicalBus: 'USB 3.2 Gen1/Gen2 UASP' },
  0x2109: { name: 'VIA Labs, Inc.', controller: 'VIA VL716 / VL830 USB4/3.2 Bridge', typicalBus: 'USB4 / USB 3.2 Gen2 UASP' },
  0x0b05: { name: 'ASUSTeK Computer Inc.', controller: 'ASUS ROG Strix Arion Bridge', typicalBus: 'USB 3.2 Gen2 (10 Gbps) NVMe UASP' },
  0x1b1c: { name: 'Corsair Memory', controller: 'Corsair External NVMe UASP Bridge', typicalBus: 'USB 3.2 Gen2x2 UASP' },
  0x25fb: { name: 'Sabrent', controller: 'Sabrent Rocket NVMe / Thunderbolt Bridge', typicalBus: 'USB4 / USB 3.2 Gen2 UASP' },
  0x1f75: { name: 'Innostor Technology Corp.', controller: 'Innostor IS917 / IS988 Bridge', typicalBus: 'USB 3.2 Gen1/Gen2' },
  0x090c: { name: 'Silicon Motion, Inc.', controller: 'SMI SM3281 / SM2320 Native UASP', typicalBus: 'USB 3.2 Gen2x2 Native UASP' },
  0x13fd: { name: 'Initio Corporation', controller: 'Initio INIC-3639 SATA/NVMe Bridge', typicalBus: 'USB 3.1 Gen1/Gen2 UASP' },
  0x058f: { name: 'Alcor Micro Corp.', controller: 'Alcor AU6438 Card Reader / Flash', typicalBus: 'USB 3.0 SD/MMC UHS-I' },
  0x05e3: { name: 'Genesys Logic, Inc.', controller: 'Genesys GL3232 SD/MMC Hub Bridge', typicalBus: 'USB 3.2 UHS-II Card Reader' },
  0x154b: { name: 'PNY Technologies', controller: 'PNY Pro Elite USB Storage Engine', typicalBus: 'USB 3.2 Gen2 UASP' },
  0x1005: { name: 'Apacer Technology', controller: 'Apacer Industrial/Consumer Bridge', typicalBus: 'USB 3.2 Gen1' }
};
