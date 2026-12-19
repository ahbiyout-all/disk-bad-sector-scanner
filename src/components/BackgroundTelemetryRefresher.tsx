import React, { useEffect, useRef } from 'react';
import { DiskDrive } from '../types';
import {
  getDriveIndexFromId,
  queryTauriPollTemperatures,
  rescanAllDrives
} from '../utils/nativeDriveEngine';

export interface BackgroundTelemetryRefresherProps {
  drives: DiskDrive[];
  onUpdateDrives: React.Dispatch<React.SetStateAction<DiskDrive[]>>;
  isActive: boolean;
  isScanning: boolean;
}

export function BackgroundTelemetryRefresher({
  drives,
  onUpdateDrives,
  isActive,
  isScanning
}: BackgroundTelemetryRefresherProps) {
  const drivesRef = useRef<DiskDrive[]>(drives);
  drivesRef.current = drives;
  const isScanningRef = useRef<boolean>(isScanning);
  isScanningRef.current = isScanning;
  const inFlightRef = useRef<boolean>(false);
  const tickRef = useRef<number>(0);
  const hasDrives = drives.length > 0;

  useEffect(() => {
    if (!isActive || !hasDrives) return;

    const interval = setInterval(async () => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      tickRef.current += 1;
      try {
        const snapshot = drivesRef.current;
        if (snapshot.length === 0) return;

        if (tickRef.current % 3 === 0 && !isScanningRef.current) {
          const updated = await rescanAllDrives(snapshot, false);
          if (updated.length === 0) return;

          onUpdateDrives(prev => {
            const prevById = new Map<string, DiskDrive>(prev.map(d => [d.id, d] as const));
            let hasChanged = updated.length !== prev.length;

            const merged = updated.map(nextDrive => {
              const existing = prevById.get(nextDrive.id);
              if (!existing) {
                hasChanged = true;
                return nextDrive;
              }
              const smartSig = (d: DiskDrive) =>
                d.smartAttributes.map(a => `${a.id}:${a.current}:${a.raw}`).join('|');

              if (
                existing.temperatureC !== nextDrive.temperatureC ||
                existing.healthScore !== nextDrive.healthScore ||
                existing.powerOnHours !== nextDrive.powerOnHours ||
                smartSig(existing) !== smartSig(nextDrive)
              ) {
                hasChanged = true;
              }

              return {
                ...nextDrive,
                hardwareSpecs: nextDrive.hardwareSpecs
                  ? {
                      ...nextDrive.hardwareSpecs,
                      currentTempC:
                        nextDrive.hardwareSpecs.currentTempC ?? existing.hardwareSpecs?.currentTempC,
                      measuredKernelLatencyUs:
                        existing.hardwareSpecs?.measuredKernelLatencyUs ??
                        nextDrive.hardwareSpecs.measuredKernelLatencyUs,
                      measuredSequentialReadMbSec:
                        existing.hardwareSpecs?.measuredSequentialReadMbSec ??
                        nextDrive.hardwareSpecs.measuredSequentialReadMbSec,
                      measuredSequentialWriteMbSec:
                        existing.hardwareSpecs?.measuredSequentialWriteMbSec ??
                        nextDrive.hardwareSpecs.measuredSequentialWriteMbSec,
                      measuredRandom4kReadIops:
                        existing.hardwareSpecs?.measuredRandom4kReadIops ??
                        nextDrive.hardwareSpecs.measuredRandom4kReadIops
                    }
                  : existing.hardwareSpecs
              };
            });

            return hasChanged ? merged : prev;
          });
          return;
        }

        const physicalIndices = snapshot
          .map(d => getDriveIndexFromId(d))
          .filter((idx): idx is number => idx !== null);
        if (physicalIndices.length === 0) return;

        const temps = await queryTauriPollTemperatures(physicalIndices);
        if (temps.length === 0) return;

        const tempByIdx = new Map<number, number>();
        for (const item of temps) {
          if (item.temperatureC !== null) {
            tempByIdx.set(item.driveIndex, item.temperatureC);
          }
        }
        if (tempByIdx.size === 0) return;

        onUpdateDrives(prev => {
          let changed = false;
          const next = prev.map(d => {
            const idx = getDriveIndexFromId(d);
            if (idx === null) return d;
            const nextTemp = tempByIdx.get(idx);
            if (nextTemp === undefined || nextTemp === d.temperatureC) return d;
            changed = true;
            return {
              ...d,
              temperatureC: nextTemp,
              hardwareSpecs: d.hardwareSpecs
                ? { ...d.hardwareSpecs, currentTempC: nextTemp }
                : d.hardwareSpecs
            };
          });
          return changed ? next : prev;
        });
      } catch {
        // Silent background error
      } finally {
        inFlightRef.current = false;
      }
    }, 10000);

    return () => clearInterval(interval);
  }, [isActive, hasDrives, onUpdateDrives]);

  return null;
}
