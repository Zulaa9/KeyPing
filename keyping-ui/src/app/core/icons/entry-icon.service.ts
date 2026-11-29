import { Injectable } from '@angular/core';
import type { PasswordMeta } from '../electron.service';
import { SERVICE_ICON_ASSETS } from './icon-registry';
import { resolveEntryIcon } from './service-icon.resolver';

/**
 * Icono de servicio de cada entrada (movido desde la página de contraseñas para compartirlo con la
 * lista compacta y el detalle). Recuerda los recursos rotos y los iconos oscuros que hay que aclarar.
 */
@Injectable({ providedIn: 'root' })
export class EntryIconService {
  private brokenIconAssets = new Set<string>();
  private autoWhiteIconAssets = new Set<string>();
  private analyzedIconAssets = new Set<string>();
  private readonly forceWhiteIconNames = new Set<string>(['github', 'notion', 'linear', 'apple', 'vercel', 'medium']);
  private readonly neverForceWhiteIconNames = new Set<string>(['epicgames', 'tumblr', 'twitterx', 'uber']);

  iconImageSrc(entry: PasswordMeta): string | null {
    const iconName = this.getEffectiveIconName(entry);
    const normalized = this.normalizeIconName(iconName);
    const candidates = [
      SERVICE_ICON_ASSETS[iconName],
      `assets/icons/services/${iconName}.svg`,
      `assets/icons/services/${normalized}.svg`,
      `assets/icons/services/${iconName}.png`,
      `assets/icons/services/${normalized}.png`
    ].filter((v): v is string => !!v);
    for (const src of candidates) {
      if (!this.brokenIconAssets.has(src)) return src;
    }
    return null;
  }

  shouldForceWhiteIcon(entry: PasswordMeta, src?: string | null): boolean {
    const iconName = this.normalizeIconName(this.getEffectiveIconName(entry));
    if (this.neverForceWhiteIconNames.has(iconName)) {
      if (src) this.autoWhiteIconAssets.delete(src);
      return false;
    }
    if (src && this.autoWhiteIconAssets.has(src)) return true;
    return this.forceWhiteIconNames.has(iconName);
  }

  onIconImageLoad(event: Event, src: string | null, entry: PasswordMeta): void {
    if (!src || this.analyzedIconAssets.has(src)) return;
    this.analyzedIconAssets.add(src);
    const iconName = this.normalizeIconName(entry.iconName || resolveEntryIcon(entry).iconName);
    if (this.neverForceWhiteIconNames.has(iconName)) {
      this.autoWhiteIconAssets.delete(src);
      return;
    }
    if (this.forceWhiteIconNames.has(iconName)) {
      this.autoWhiteIconAssets.add(src);
      return;
    }
    const img = event.target as HTMLImageElement | null;
    if (!img || !img.naturalWidth || !img.naturalHeight) return;
    try {
      const canvas = document.createElement('canvas');
      const size = 24;
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(img, 0, 0, size, size);
      const data = ctx.getImageData(0, 0, size, size).data;
      let pixels = 0;
      let lumSum = 0;
      let chromaSum = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 20) continue;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        lumSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
        chromaSum += Math.max(r, g, b) - Math.min(r, g, b);
        pixels++;
      }
      if (!pixels) return;
      if (lumSum / pixels < 105 && chromaSum / pixels < 28) this.autoWhiteIconAssets.add(src);
    } catch {
      // Ignora errores de análisis y mantiene el renderizado normal.
    }
  }

  onIconImageError(src: string | null): void {
    if (src) this.brokenIconAssets.add(src);
  }

  fallbackText(entry: PasswordMeta): string {
    const raw = (entry.label || '').trim();
    if (!raw) return '?';
    const parts = raw.split(/[^\p{L}\p{N}]+/u).map(p => p.trim()).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return parts[0].slice(0, 2).toUpperCase();
  }

  /** Icono que se guarda al crear o editar (manual se respeta; si no, se detecta por nombre y enlaces). */
  resolveForSave(current: PasswordMeta | null, next: { label?: string; loginUrl?: string; passwordChangeUrl?: string; username?: string; email?: string }):
    { iconName?: string; iconSource?: 'auto' | 'manual'; detectedService?: string } {
    if (current?.iconSource === 'manual' && current.iconName) {
      return { iconName: current.iconName, iconSource: 'manual', detectedService: current.detectedService };
    }
    const resolved = resolveEntryIcon(next);
    return { iconName: resolved.iconName, iconSource: 'auto', detectedService: resolved.serviceId };
  }

  private normalizeIconName(iconName: string): string {
    return (iconName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  private getEffectiveIconName(entry: PasswordMeta): string {
    const storedIconName = entry.iconName || '';
    const normalizedStored = this.normalizeIconName(storedIconName);
    if (entry.iconSource === 'manual' && normalizedStored) return storedIconName;
    const resolvedIconName = resolveEntryIcon(entry).iconName || '';
    const normalizedResolved = this.normalizeIconName(resolvedIconName);
    if (!normalizedStored) return resolvedIconName;
    if (normalizedStored === 'generic' && normalizedResolved && normalizedResolved !== 'generic') return resolvedIconName;
    if (entry.iconSource === 'auto' && normalizedResolved && normalizedResolved !== 'generic' && normalizedStored !== normalizedResolved) {
      return resolvedIconName;
    }
    return storedIconName;
  }
}
