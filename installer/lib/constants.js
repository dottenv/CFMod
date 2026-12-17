/**
 * Константы установщика CFMod.
 *
 * Адреса продукта не дублируются: единственный источник — src/constants.js.
 * Здесь добавляются только служебные адреса загрузки инструментов.
 */
import {
  ENDPOINTS as PRODUCT_ENDPOINTS,
  CLOUDPUB as PRODUCT_CLOUDPUB
} from "../../src/constants.js";

export const ENDPOINTS = Object.freeze({
  ...PRODUCT_ENDPOINTS,
  /** Официальный индекс релизов Node.js. */
  nodeIndex: "https://nodejs.org/dist/index.json",
  /** База дистрибутивов Node.js; версия добавляется как /v<version>/. */
  nodeDistBase: "https://nodejs.org/dist",
  /** Каталог стабильных архивов CloudPub CLI. */
  cloudpubDownload: "https://cloudpub.ru/download/stable/"
});

export const CLOUDPUB = Object.freeze({
  webClientAuthEnabled: PRODUCT_CLOUDPUB.webClientAuthEnabled,
  webClientAuth: PRODUCT_CLOUDPUB.webClientAuth,
  webClientAclRole: PRODUCT_CLOUDPUB.webClientAclRole
});

/** Минимальная мажорная версия Node.js для установщика и локального сервера. */
export const MIN_NODE_MAJOR = 20;

/** Имена файлов и каталогов установщика. */
export const CONFIG_FILE = "installer.local.json";
export const CACHE_DIR = ".installer-cache";
export const CRX_FILE = "crmfix-extension.crx";
export const TRAY_SCRIPT = "tray.ps1";
export const LOCAL_WEB_URL_FILE = "local-web-url.json";
export const LOCAL_WEB_URL_RELATIVE_PATH = "shared/local-web-url.json";

/** Переменные окружения. */
export const TOKEN_ENV = "CFMOD_CLOUDPUB_TOKEN";
export const EXTENSION_DIR_ENV = "CFMOD_EXTENSION_DIR";

/** Маскировка секретов во всех сообщениях установщика. */
export const REDACTED = "[СКРЫТО]";

/** Отображаемое имя продукта. */
export const PRODUCT_NAME = "CFMod";
