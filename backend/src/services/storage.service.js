const crypto = require('crypto');
const minioClient = require('../config/minio');
const { calculateChecksum } = require('../utils/helpers');
const { InternalError, NotFoundError } = require('../utils/errors');

// GO-LIVE-6 B3 — un objet absent de MinIO (record orphelin) ne doit pas produire un 500 :
// on lève une erreur "Fichier indisponible" (404) exploitable proprement côté API.
function isObjectMissing(error) {
  if (!error) return false;
  const code = error.code || error.Code;
  return code === 'NoSuchKey' || code === 'NotFound' || code === 'NoSuchBucket'
    || /does not exist|not exist|no such key/i.test(error.message || '');
}

const ENCRYPTION_ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;
const AUTH_TAG_LENGTH = 16;

function safeMetadata(meta) {
  const out = {};
  for (const [k, v] of Object.entries(meta || {})) {
    if (v === undefined || v === null) continue;
    const str = String(v);
    out[k] = /^[\x20-\x7e]*$/.test(str) ? str : encodeURIComponent(str);
  }
  return out;
}

class StorageService {
  constructor() {
    this.bucket = process.env.MINIO_BUCKET || 'lexdoc-dev';
    // SECU-1 — plus de clé aléatoire de repli (fichiers illisibles après redémarrage) : clé obligatoire.
    this.encryptionKey = process.env.ENCRYPTION_KEY;
  }

  /**
   * Encrypt buffer using AES-256-GCM
   */
  key() {
    if (!this.encryptionKey) throw new Error('ENCRYPTION_KEY manquant : chiffrement/déchiffrement impossible');
    return Buffer.from(this.encryptionKey, 'hex');
  }

  encrypt(buffer) {
    const iv = crypto.randomBytes(IV_LENGTH);
    const key = this.key();
    const cipher = crypto.createCipheriv(ENCRYPTION_ALGORITHM, key, iv);

    const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return {
      encryptedData: Buffer.concat([iv, authTag, encrypted]),
      iv: iv.toString('hex'),
      authTag: authTag.toString('hex'),
    };
  }

  /**
   * Decrypt buffer using AES-256-GCM
   */
  decrypt(encryptedBuffer, ivHex, authTagHex) {
    const key = this.key();
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');

    // Extract encrypted data (skip iv and authTag from combined buffer)
    const encryptedData = encryptedBuffer.slice(IV_LENGTH + AUTH_TAG_LENGTH);

    const decipher = crypto.createDecipheriv(ENCRYPTION_ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);

    return Buffer.concat([decipher.update(encryptedData), decipher.final()]);
  }

  /**
   * Upload file with optional encryption
   */
  async uploadFile(buffer, objectKey, metadata = {}, encrypt = true) {
    try {
      let dataToUpload = buffer;
      let encryptionInfo = { iv: null, authTag: null };

      if (encrypt) {
        const { encryptedData, iv, authTag } = this.encrypt(buffer);
        dataToUpload = encryptedData;
        encryptionInfo = { iv, authTag };
      }

      await minioClient.putObject(
        this.bucket,
        objectKey,
        dataToUpload,
        dataToUpload.length,
        // EXT-1 (B) — les métadonnées S3 sont des en-têtes HTTP : une valeur non ASCII (nom accentué) faisait échouer
        // la signature (SignatureDoesNotMatch). Valeurs non ASCII encodées ; le nom d'origine n'y est plus envoyé.
        safeMetadata({ ...metadata, encrypted: encrypt.toString() })
      );

      return {
        bucket: this.bucket,
        objectKey,
        size: buffer.length,
        encryptedSize: dataToUpload.length,
        checksum: calculateChecksum(buffer),
        isEncrypted: encrypt,
        ...encryptionInfo,
      };
    } catch (error) {
      console.error('Upload error:', error);
      throw new InternalError('File upload failed');
    }
  }

  /**
   * Download file with optional decryption
   */
  async downloadFile(objectKey, ivHex = null, authTagHex = null) {
    try {
      const stream = await minioClient.getObject(this.bucket, objectKey);
      const chunks = [];

      const buffer = await new Promise((resolve, reject) => {
        stream.on('data', (chunk) => chunks.push(chunk));
        stream.on('end', () => resolve(Buffer.concat(chunks)));
        stream.on('error', reject);
      });

      // If encryption info provided, decrypt
      if (ivHex && authTagHex) {
        return this.decrypt(buffer, ivHex, authTagHex);
      }

      return buffer;
    } catch (error) {
      // GO-LIVE-6 B3 — objet absent (orphelin) → 404 "Fichier indisponible", pas 500.
      if (isObjectMissing(error)) {
        throw new NotFoundError('Fichier indisponible');
      }
      console.error('Download error:', error);
      throw new InternalError('File download failed');
    }
  }

  /**
   * Download and decrypt file (convenience method)
   */
  async downloadDecrypted(objectKey, ivHex, authTagHex) {
    return this.downloadFile(objectKey, ivHex, authTagHex);
  }

  async deleteFile(objectKey) {
    try {
      await minioClient.removeObject(this.bucket, objectKey);
    } catch (error) {
      throw new InternalError('File deletion failed');
    }
  }

  async generatePresignedUrl(objectKey, expirySeconds = 3600) {
    try {
      return await minioClient.presignedGetObject(
        this.bucket,
        objectKey,
        expirySeconds
      );
    } catch (error) {
      throw new InternalError('URL generation failed');
    }
  }

  /**
   * Check if file exists
   */
  async fileExists(objectKey) {
    try {
      await minioClient.statObject(this.bucket, objectKey);
      return true;
    } catch (error) {
      return false;
    }
  }

  /**
   * Get file metadata
   */
  async getFileStats(objectKey) {
    try {
      return await minioClient.statObject(this.bucket, objectKey);
    } catch (error) {
      throw new InternalError('Failed to get file stats');
    }
  }

  /**
   * Copy file within bucket
   */
  async copyFile(sourceKey, destKey) {
    try {
      await minioClient.copyObject(
        this.bucket,
        destKey,
        `/${this.bucket}/${sourceKey}`
      );
      return { bucket: this.bucket, objectKey: destKey };
    } catch (error) {
      throw new InternalError('File copy failed');
    }
  }
}

module.exports = new StorageService();
module.exports.safeMetadata = safeMetadata;
