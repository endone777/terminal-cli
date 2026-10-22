// PHP + NGINX: what to run on the server. Pure functions from choices to
// shell scripts and config files, so they can be previewed and tested.

export type Family = "debian" | "rhel";
export type Template = "laravel" | "symfony" | "wordpress" | "php";

export const PHP_VERSIONS = ["8.1", "8.2", "8.3", "8.4"] as const;
export type PhpVersion = (typeof PHP_VERSIONS)[number];

/** Extensions offered in the wizard (Debian package suffixes in comments). */
export const EXTENSIONS = [
  "mbstring",
  "xml",
  "curl",
  "zip",
  "intl",
  "gd",
  "bcmath",
  "opcache",
  "pdo_mysql",
  "pdo_pgsql",
  "redis",
] as const;
export type Extension = (typeof EXTENSIONS)[number];

export interface ServerInfo {
  os: string;
  osLike: string;
  osVersion: string;
  family: Family | null;
  pm: "apt" | "dnf" | "yum" | null;
  nginx: string | null;
  php: string | null;
  fpm: string[];
  composer: string | null;
  certbot: boolean;
  root: boolean;
  sudoNoPassword: boolean;
}

/** One unit of work shown before it runs. */
export interface Step {
  title: string;
  script: string;
  root: boolean;
  /** Changes or removes something that is hard to undo. */
  danger?: boolean;
}

/** Prints key=value lines about the server; needs no root. */
export const DETECT_SCRIPT = `. /etc/os-release 2>/dev/null
echo "os=$ID"; echo "os_like=$ID_LIKE"; echo "os_version=$VERSION_ID"
if command -v apt-get >/dev/null; then echo pm=apt
elif command -v dnf >/dev/null; then echo pm=dnf
elif command -v yum >/dev/null; then echo pm=yum; fi
command -v nginx >/dev/null && echo "nginx=$(nginx -v 2>&1 | sed 's|.*/||')"
for v in 8.1 8.2 8.3 8.4; do
  if command -v php-fpm$v >/dev/null || [ -x /usr/sbin/php-fpm$v ]; then echo "fpm=$v"; fi
done
if [ -x /usr/sbin/php-fpm ]; then echo "fpm=$(/usr/sbin/php-fpm -v 2>/dev/null | sed -n 's/^PHP \\([0-9]*\\.[0-9]*\\).*/\\1/p')"; fi
command -v php >/dev/null && echo "php=$(php -r 'echo PHP_MAJOR_VERSION.".".PHP_MINOR_VERSION;')"
command -v composer >/dev/null && echo "composer=$(composer --version 2>/dev/null | awk '{print $3}')"
command -v certbot >/dev/null && echo certbot=1
[ "$(id -u)" = 0 ] && echo root=1
sudo -n true 2>/dev/null && echo sudo_nopass=1
exit 0`;

export function parseDetect(out: string): ServerInfo {
  const kv: Record<string, string[]> = {};
  for (const line of out.split("\n")) {
    const i = line.indexOf("=");
    if (i <= 0) continue;
    const key = line.slice(0, i).trim();
    const value = line.slice(i + 1).trim();
    (kv[key] ??= []).push(value);
  }
  const one = (k: string) => kv[k]?.[0] || null;
  const os = one("os") ?? "";
  const like = one("os_like") ?? "";
  const ids = `${os} ${like}`;
  const family: Family | null = /debian|ubuntu|astra/.test(ids)
    ? "debian"
    : /rhel|fedora|centos|rocky|almalinux/.test(ids)
      ? "rhel"
      : null;
  const pm = one("pm");
  return {
    os,
    osLike: like,
    osVersion: one("os_version") ?? "",
    family,
    pm: pm === "apt" || pm === "dnf" || pm === "yum" ? pm : null,
    nginx: one("nginx"),
    php: one("php"),
    fpm: [...new Set((kv.fpm ?? []).filter(Boolean))].sort(),
    composer: one("composer"),
    certbot: !!one("certbot"),
    root: !!one("root"),
    sudoNoPassword: !!one("sudo_nopass"),
  };
}

/** A string as one single-quoted shell word. */
export const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** A file written by a script; the text goes in verbatim (quoted heredoc). */
function writeFile(path: string, text: string): string {
  return `cat > ${q(path)} <<'ORBIT_EOF'\n${text.replace(/\n?$/, "\n")}ORBIT_EOF`;
}

// ---------- install ----------

function debianPackages(v: string, exts: Extension[]): string[] {
  const map: Partial<Record<Extension, string>> = { pdo_mysql: "mysql", pdo_pgsql: "pgsql" };
  return [`php${v}-fpm`, `php${v}-cli`, ...exts.map((e) => `php${v}-${map[e] ?? e}`)];
}

function rhelPackages(exts: Extension[]): string[] {
  const map: Partial<Record<Extension, string>> = {
    pdo_mysql: "mysqlnd",
    pdo_pgsql: "pgsql",
    redis: "pecl-redis5",
    curl: "common",
    xml: "xml",
    zip: "pecl-zip",
  };
  return ["php-fpm", "php-cli", ...new Set(exts.map((e) => `php-${map[e] ?? e}`))];
}

export interface InstallOptions {
  version: PhpVersion;
  extensions: Extension[];
  composer: boolean;
  /** ondrej/php (Ubuntu), sury.org (Debian) or remi (RHEL): every PHP version. */
  thirdPartyRepo: boolean;
}

export function installSteps(info: ServerInfo, o: InstallOptions): Step[] {
  const v = o.version;
  const steps: Step[] = [];
  if (info.family === "debian") {
    if (o.thirdPartyRepo) {
      steps.push({
        title:
          info.os === "ubuntu" ? "Repository ppa:ondrej/php" : "Repository packages.sury.org/php",
        root: true,
        script:
          info.os === "ubuntu"
            ? `export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y software-properties-common ca-certificates
add-apt-repository -y ppa:ondrej/php
apt-get update`
            : `export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl lsb-release
curl -fsSL https://packages.sury.org/php/apt.gpg -o /usr/share/keyrings/sury-php.gpg
echo "deb [signed-by=/usr/share/keyrings/sury-php.gpg] https://packages.sury.org/php/ $(lsb_release -sc) main" > /etc/apt/sources.list.d/sury-php.list
apt-get update`,
      });
    }
    steps.push({
      title: `NGINX and PHP ${v}`,
      root: true,
      script: `export DEBIAN_FRONTEND=noninteractive
apt-get install -y nginx ${debianPackages(v, o.extensions).join(" ")}
systemctl enable --now nginx php${v}-fpm`,
    });
  } else {
    const dnf = info.pm === "yum" ? "yum" : "dnf";
    if (o.thirdPartyRepo) {
      steps.push({
        title: "Repositories EPEL and remi",
        root: true,
        script: `${dnf} install -y epel-release
${dnf} install -y https://rpms.remirepo.net/enterprise/remi-release-$(rpm -E %rhel).rpm
${dnf} module reset -y php
${dnf} module enable -y php:remi-${v}`,
      });
    }
    steps.push({
      title: `NGINX and PHP ${v}`,
      root: true,
      script: `${dnf} install -y nginx ${rhelPackages(o.extensions).join(" ")}
systemctl enable --now nginx php-fpm`,
    });
  }
  if (o.composer) {
    steps.push({
      title: "Composer (installer checked against its published hash)",
      root: true,
      script: `set -e
cd /tmp
EXPECTED="$(php -r 'copy("https://composer.github.io/installer.sig", "php://stdout");')"
php -r "copy('https://getcomposer.org/installer', 'composer-setup.php');"
ACTUAL="$(php -r "echo hash_file('sha384', 'composer-setup.php');")"
if [ "$EXPECTED" != "$ACTUAL" ]; then echo 'Composer installer hash mismatch' >&2; rm -f composer-setup.php; exit 1; fi
php composer-setup.php --quiet --install-dir=/usr/local/bin --filename=composer
rm -f composer-setup.php
composer --version`,
    });
  }
  return steps;
}

// ---------- sites ----------

export interface SiteOptions {
  domain: string;
  /** Extra names, e.g. www.example.com. */
  aliases: string[];
  /** Project folder; Laravel / Symfony serve its public/. */
  root: string;
  template: Template;
  php: string;
  /** System user owning the files and running the pool. */
  user: string;
}

export interface Paths {
  nginxConf: string;
  nginxEnabled: string | null;
  pool: string;
  socket: string;
  fpmService: string;
  fpmBinary: string;
  webUser: string;
}

/** A name usable for files, pools and sockets. */
export const siteName = (domain: string) =>
  domain
    .toLowerCase()
    .replace(/[^a-z0-9.-]/g, "-")
    .replace(/^-+|-+$/g, "");

export function paths(family: Family, domain: string, php: string): Paths {
  const name = siteName(domain);
  return family === "debian"
    ? {
        nginxConf: `/etc/nginx/sites-available/${name}.conf`,
        nginxEnabled: `/etc/nginx/sites-enabled/${name}.conf`,
        pool: `/etc/php/${php}/fpm/pool.d/${name}.conf`,
        socket: `/run/php/${name}.sock`,
        fpmService: `php${php}-fpm`,
        fpmBinary: `php-fpm${php}`,
        webUser: "www-data",
      }
    : {
        nginxConf: `/etc/nginx/conf.d/${name}.conf`,
        nginxEnabled: null,
        pool: `/etc/php-fpm.d/${name}.conf`,
        socket: `/run/php-fpm/${name}.sock`,
        fpmService: "php-fpm",
        fpmBinary: "php-fpm",
        webUser: "nginx",
      };
}

export const webRoot = (o: Pick<SiteOptions, "root" | "template">) =>
  o.template === "laravel" || o.template === "symfony"
    ? `${o.root.replace(/\/+$/, "")}/public`
    : o.root;

export function nginxConfig(o: SiteOptions, p: Paths): string {
  const name = siteName(o.domain);
  const names = [o.domain, ...o.aliases].join(" ");
  const php = `    location ~ \\.php$ {
        fastcgi_split_path_info ^(.+\\.php)(/.+)$;
        fastcgi_pass unix:${p.socket};
        fastcgi_index index.php;
        include fastcgi_params;
        fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name;
        fastcgi_param DOCUMENT_ROOT $realpath_root;
    }`;
  const routes: Record<Template, string> = {
    laravel: `    location / {
        try_files $uri $uri/ /index.php?$query_string;
    }

${php}`,
    symfony: `    location / {
        try_files $uri /index.php$is_args$args;
    }

    location ~ ^/index\\.php(/|$) {
        fastcgi_pass unix:${p.socket};
        fastcgi_split_path_info ^(.+\\.php)(/.*)$;
        include fastcgi_params;
        fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name;
        fastcgi_param DOCUMENT_ROOT $realpath_root;
        internal;
    }

    location ~ \\.php$ {
        return 404;
    }`,
    wordpress: `    location / {
        try_files $uri $uri/ /index.php?$args;
    }

    location = /xmlrpc.php {
        deny all;
    }

    location ~* \\.(?:css|js|jpe?g|png|gif|ico|svg|webp|woff2?)$ {
        expires 30d;
        access_log off;
    }

${php}`,
    php: `    location / {
        try_files $uri $uri/ =404;
    }

${php}`,
  };
  return `# Managed by Orbit (PHP + NGINX). Template: ${o.template}.
server {
    listen 80;
    listen [::]:80;
    server_name ${names};
    root ${webRoot(o)};
    index index.php index.html;
    charset utf-8;
    client_max_body_size 64m;

    access_log /var/log/nginx/${name}.access.log;
    error_log /var/log/nginx/${name}.error.log;

${routes[o.template]}

    location ~ /\\.(?!well-known) {
        deny all;
    }
}
`;
}

export function poolConfig(o: SiteOptions, p: Paths): string {
  const name = siteName(o.domain);
  return `; Managed by Orbit (PHP + NGINX): pool of ${o.domain}
[${name}]
user = ${o.user}
group = ${o.user}
listen = ${p.socket}
listen.owner = ${p.webUser}
listen.group = ${p.webUser}
listen.mode = 0660
pm = dynamic
pm.max_children = 10
pm.start_servers = 2
pm.min_spare_servers = 1
pm.max_spare_servers = 4
pm.max_requests = 500
php_admin_value[error_log] = /var/log/php-fpm-${name}.log
php_admin_flag[log_errors] = on
`;
}

/**
 * Applies changed config files safely: keeps backups, checks php-fpm and
 * nginx, reloads only if both pass, else puts the old files back.
 */
export function safeApply(
  files: { path: string; text: string }[],
  p: Pick<Paths, "fpmService" | "fpmBinary">,
  extra = "",
): string {
  const list = files.map((f) => q(f.path)).join(" ");
  return `set -u
TS=$(date +%Y%m%d%H%M%S)
CHANGED=""
for f in ${list}; do
  if [ -e "$f" ]; then cp -a "$f" "$f.orbit-bak.$TS"; fi
  CHANGED="$CHANGED $f"
done
rollback() {
  echo "Check failed: restoring the previous configuration" >&2
  for f in $CHANGED; do
    if [ -e "$f.orbit-bak.$TS" ]; then mv -f "$f.orbit-bak.$TS" "$f"; else rm -f "$f"; fi
  done
  ${extraRollback(extra)}
  exit 1
}
${files.map((f) => `mkdir -p ${q(f.path.replace(/\/[^/]*$/, ""))}\n${writeFile(f.path, f.text)}`).join("\n")}
${extra}
${p.fpmBinary} -t || rollback
nginx -t || rollback
systemctl reload ${p.fpmService} || systemctl restart ${p.fpmService} || rollback
systemctl reload nginx || rollback
echo "Applied. Backups: *.orbit-bak.$TS"`;
}

/** Undoing `extra` (the enabled-site symlink) on rollback. */
function extraRollback(extra: string): string {
  const link = /ln -sfn \S+ ('[^']+')/.exec(extra);
  return link ? `rm -f ${link[1]}` : ":";
}

export function createSiteSteps(info: ServerInfo, o: SiteOptions): Step[] {
  const family = info.family ?? "debian";
  const p = paths(family, o.domain, o.php);
  const web = webRoot(o);
  const placeholder =
    o.template === "wordpress"
      ? ""
      : `[ -e ${q(web + "/index.php")} ] || printf '%s\\n' '<?php echo "It works: " . PHP_VERSION;' > ${q(web + "/index.php")}`;
  const writable =
    o.template === "laravel"
      ? `\nmkdir -p ${q(o.root + "/storage")} ${q(o.root + "/bootstrap/cache")}\nchmod -R ug+rwX ${q(o.root + "/storage")} ${q(o.root + "/bootstrap/cache")}`
      : o.template === "symfony"
        ? `\nmkdir -p ${q(o.root + "/var")}\nchmod -R ug+rwX ${q(o.root + "/var")}`
        : "";
  return [
    {
      title: `Folder ${web} and its owner ${o.user}`,
      root: true,
      script: `set -e
id -u ${q(o.user)} >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin ${q(o.user)}
mkdir -p ${q(web)}
${placeholder}
chown -R ${q(o.user + ":" + o.user)} ${q(o.root)}
find ${q(o.root)} -type d -exec chmod 755 {} +
find ${q(o.root)} -type f -exec chmod 644 {} +${writable}`,
    },
    {
      title: `PHP-FPM pool and NGINX site ${o.domain} (checked, rolled back on error)`,
      root: true,
      script: safeApply(
        [
          { path: p.pool, text: poolConfig(o, p) },
          { path: p.nginxConf, text: nginxConfig(o, p) },
        ],
        p,
        p.nginxEnabled ? `ln -sfn ${q(p.nginxConf)} ${q(p.nginxEnabled)}` : "",
      ),
    },
  ];
}

// ---------- HTTPS ----------

export function certbotSteps(info: ServerInfo, domains: string[], email: string): Step[] {
  const install =
    info.family === "rhel"
      ? `${info.pm === "yum" ? "yum" : "dnf"} install -y epel-release && ${info.pm === "yum" ? "yum" : "dnf"} install -y certbot python3-certbot-nginx`
      : "DEBIAN_FRONTEND=noninteractive apt-get install -y certbot python3-certbot-nginx";
  return [
    ...(info.certbot ? [] : [{ title: "Certbot", root: true, script: install }]),
    {
      title: `Let's Encrypt certificate for ${domains.join(", ")}`,
      root: true,
      script: `certbot --nginx --non-interactive --agree-tos --redirect -m ${q(email)} ${domains.map((d) => `-d ${q(d)}`).join(" ")}`,
    },
    {
      title: "Automatic renewal",
      root: true,
      script: `systemctl enable --now certbot.timer 2>/dev/null || systemctl enable --now certbot-renew.timer 2>/dev/null || echo 'No certbot timer: add "certbot renew -q" to cron'
certbot renew --dry-run`,
    },
  ];
}

// ---------- sites panel ----------

export interface SiteInfo {
  file: string;
  name: string;
  enabled: boolean;
  serverName: string;
  socket: string;
  php: string | null;
}

/** Lists NGINX sites: file|enabled|server_name|socket|php. */
export function listSitesScript(family: Family): string {
  const dir = family === "debian" ? "/etc/nginx/sites-available" : "/etc/nginx/conf.d";
  const pools = family === "debian" ? "/etc/php/*/fpm/pool.d/*.conf" : "/etc/php-fpm.d/*.conf";
  return `for f in ${dir}/*; do
  [ -f "$f" ] || continue
  case "$f" in *.orbit-bak.*) continue ;; esac
  name=$(basename "$f")
  ${family === "debian" ? 'if [ -e "/etc/nginx/sites-enabled/$name" ]; then en=1; else en=0; fi' : 'case "$f" in *.conf) en=1 ;; *) en=0 ;; esac'}
  sn=$(sed -n 's/^[[:space:]]*server_name[[:space:]]*\\([^;]*\\);.*/\\1/p' "$f" | head -n1)
  sock=$(sed -n 's/.*fastcgi_pass[[:space:]]*unix:\\([^;]*\\);.*/\\1/p' "$f" | head -n1)
  php=""
  if [ -n "$sock" ]; then
    pool=$(grep -l "^listen = $sock" ${pools} 2>/dev/null | head -n1)
    ${family === "debian" ? 'php=$(echo "$pool" | sed -n "s|/etc/php/\\([^/]*\\)/.*|\\1|p")' : 'php=$(php-fpm -v 2>/dev/null | sed -n "s/^PHP \\([0-9]*\\.[0-9]*\\).*/\\1/p")'}
  fi
  echo "site|$f|$en|$sn|$sock|$php"
done
exit 0`;
}

export function parseSites(out: string): SiteInfo[] {
  return out
    .split("\n")
    .filter((l) => l.startsWith("site|"))
    .map((l) => {
      const [, file, en, serverName, socket, php] = l.split("|");
      return {
        file,
        name: file.slice(file.lastIndexOf("/") + 1),
        enabled: en === "1",
        serverName: serverName.trim(),
        socket,
        php: php || null,
      };
    });
}

/** Turns a site on or off (Debian: the sites-enabled link; RHEL: the .conf suffix). */
export function toggleSiteSteps(family: Family, site: SiteInfo, on: boolean): Step[] {
  const script =
    family === "debian"
      ? on
        ? `ln -sfn ${q(site.file)} ${q("/etc/nginx/sites-enabled/" + site.name)}
nginx -t || { rm -f ${q("/etc/nginx/sites-enabled/" + site.name)}; exit 1; }
systemctl reload nginx`
        : `rm -f ${q("/etc/nginx/sites-enabled/" + site.name)}
nginx -t && systemctl reload nginx`
      : on
        ? `mv ${q(site.file)} ${q(site.file.replace(/\.disabled$/, ""))}
nginx -t || { mv ${q(site.file.replace(/\.disabled$/, ""))} ${q(site.file)}; exit 1; }
systemctl reload nginx`
        : `mv ${q(site.file)} ${q(site.file + ".disabled")}
nginx -t && systemctl reload nginx`;
  return [{ title: `${on ? "Enable" : "Disable"} ${site.name}`, root: true, script, danger: !on }];
}

/** Moves a site's pool to another PHP version (Debian: one pool dir per version). */
export function switchPhpSteps(site: SiteInfo, from: string, to: string): Step[] {
  const name = site.name.replace(/\.conf$/, "");
  const src = `/etc/php/${from}/fpm/pool.d/${name}.conf`;
  const dst = `/etc/php/${to}/fpm/pool.d/${name}.conf`;
  return [
    {
      title: `${site.name}: PHP ${from} → ${to}`,
      root: true,
      script: `set -e
[ -d /etc/php/${to}/fpm/pool.d ] || { echo "PHP ${to} FPM is not installed" >&2; exit 1; }
cp -a ${q(src)} ${q(dst)}
php-fpm${to} -t || { rm -f ${q(dst)}; exit 1; }
systemctl reload php${to}-fpm
mv ${q(src)} ${q(src + ".orbit-bak")}
systemctl reload php${from}-fpm
echo "Socket stays the same, NGINX needs no change."`,
    },
  ];
}

export function restartSteps(family: Family, php: string | null): Step[] {
  const fpm = family === "debian" && php ? `php${php}-fpm` : "php-fpm";
  return [
    {
      title: `Restart nginx and ${fpm}`,
      root: true,
      script: `nginx -t && systemctl restart nginx ${fpm} && systemctl --no-pager status nginx ${fpm} | head -n 20`,
    },
  ];
}

// ---------- php.ini ----------

export interface PhpIni {
  memory_limit: string;
  upload_max_filesize: string;
  post_max_size: string;
  max_execution_time: string;
  "opcache.enable": "0" | "1";
  "opcache.memory_consumption": string;
  "opcache.validate_timestamps": "0" | "1";
}

export const DEFAULT_INI: PhpIni = {
  memory_limit: "256M",
  upload_max_filesize: "64M",
  post_max_size: "64M",
  max_execution_time: "60",
  "opcache.enable": "1",
  "opcache.memory_consumption": "128",
  "opcache.validate_timestamps": "1",
};

function iniDirs(family: Family, php: string): string[] {
  return family === "debian"
    ? [`/etc/php/${php}/fpm/conf.d`, `/etc/php/${php}/cli/conf.d`]
    : ["/etc/php.d"];
}

export function phpIniSteps(family: Family, php: string, ini: PhpIni): Step[] {
  const text =
    "; Managed by Orbit (PHP + NGINX)\n" +
    Object.entries(ini)
      .map(([k, v]) => `${k} = ${String(v).replace(/[^\w.]/g, "")}`)
      .join("\n");
  const fpm = family === "debian" ? `php${php}-fpm` : "php-fpm";
  return [
    {
      title: `php.ini settings for PHP ${php}`,
      root: true,
      script: `set -e
${iniDirs(family, php)
  .map((d) => `mkdir -p ${q(d)}\n${writeFile(`${d}/99-orbit.ini`, text)}`)
  .join("\n")}
${family === "debian" ? `php-fpm${php}` : "php-fpm"} -t
systemctl reload ${fpm}`,
    },
  ];
}

export function xdebugSteps(info: ServerInfo, php: string, on: boolean): Step[] {
  const family = info.family ?? "debian";
  const dir = iniDirs(family, php)[0];
  const fpm = family === "debian" ? `php${php}-fpm` : "php-fpm";
  const pkg =
    family === "debian"
      ? `DEBIAN_FRONTEND=noninteractive apt-get install -y php${php}-xdebug`
      : `${info.pm === "yum" ? "yum" : "dnf"} install -y php-pecl-xdebug3`;
  const ini = `; Managed by Orbit (PHP + NGINX)
zend_extension=xdebug.so
xdebug.mode=debug,develop
xdebug.start_with_request=trigger
xdebug.client_host=127.0.0.1
xdebug.client_port=9003`;
  return [
    {
      title: `Xdebug ${on ? "on" : "off"} for PHP ${php}`,
      root: true,
      script: on
        ? `set -e
${pkg}
${writeFile(`${dir}/99-orbit-xdebug.ini`, ini)}
systemctl reload ${fpm}`
        : `rm -f ${q(`${dir}/99-orbit-xdebug.ini`)}
systemctl reload ${fpm}`,
    },
  ];
}

// ---------- logs ----------

export interface LogFile {
  label: string;
  path: string;
}

export function logFiles(info: ServerInfo, sites: SiteInfo[], projectRoot = ""): LogFile[] {
  const family = info.family ?? "debian";
  const logs: LogFile[] = [
    { label: "nginx access", path: "/var/log/nginx/access.log" },
    { label: "nginx error", path: "/var/log/nginx/error.log" },
  ];
  for (const s of sites) {
    const n = s.name.replace(/\.conf(\.disabled)?$/, "");
    logs.push(
      { label: `${n} access`, path: `/var/log/nginx/${n}.access.log` },
      { label: `${n} error`, path: `/var/log/nginx/${n}.error.log` },
      { label: `${n} php-fpm`, path: `/var/log/php-fpm-${n}.log` },
    );
  }
  for (const v of info.fpm)
    logs.push({
      label: `php-fpm ${v}`,
      path: family === "debian" ? `/var/log/php${v}-fpm.log` : "/var/log/php-fpm/error.log",
    });
  if (projectRoot)
    logs.push({
      label: "laravel.log",
      path: `${projectRoot.replace(/\/+$/, "")}/storage/logs/laravel.log`,
    });
  return logs;
}

/** Follows a log in the terminal, optionally only lines matching `filter`. */
export function tailCommand(path: string, filter: string, sudo: boolean): string {
  const tail = `${sudo ? "sudo " : ""}tail -n 200 -F ${q(path)}`;
  return filter.trim() ? `${tail} | grep --line-buffered -i -- ${q(filter.trim())}` : tail;
}

// ---------- local docker-compose ----------

export interface ComposeOptions {
  php: PhpVersion;
  template: Template;
  db: "mysql" | "postgres" | "none";
  redis: boolean;
  port: number;
}

/** Files of a local NGINX + PHP-FPM (+ database, Redis) setup for a project folder. */
export function composeFiles(o: ComposeOptions): { path: string; text: string }[] {
  const pub =
    o.template === "laravel" || o.template === "symfony" ? "/var/www/html/public" : "/var/www/html";
  const exts = ["pdo_mysql", "pdo_pgsql", "zip", "intl", "bcmath", "opcache", "gd"];
  const dockerfile = `FROM php:${o.php}-fpm
RUN apt-get update && apt-get install -y --no-install-recommends \\
        libzip-dev libicu-dev libpq-dev libpng-dev libjpeg-dev libfreetype6-dev unzip git \\
    && docker-php-ext-configure gd --with-freetype --with-jpeg \\
    && docker-php-ext-install ${exts.join(" ")} \\
${o.redis ? "    && pecl install redis && docker-php-ext-enable redis \\\n" : ""}    && rm -rf /var/lib/apt/lists/*
COPY --from=composer:2 /usr/bin/composer /usr/bin/composer
WORKDIR /var/www/html
`;
  const nginx = nginxConfig(
    {
      domain: "localhost",
      aliases: [],
      root: "/var/www/html",
      template: o.template,
      php: o.php,
      user: "www-data",
    },
    { ...paths("debian", "localhost", o.php), socket: "" },
  )
    .replace(/fastcgi_pass unix:;/g, "fastcgi_pass php:9000;")
    .replace(/root [^;]+;/, `root ${pub};`)
    .replace(/access_log [^;]+;/, "access_log /dev/stdout;")
    .replace(/error_log [^;]+;/, "error_log /dev/stderr;");
  const services: string[] = [
    `  nginx:
    image: nginx:stable-alpine
    ports:
      - "${o.port}:80"
    volumes:
      - ./:/var/www/html
      - ./docker/nginx/default.conf:/etc/nginx/conf.d/default.conf:ro
    depends_on:
      - php`,
    `  php:
    build: ./docker/php
    volumes:
      - ./:/var/www/html${o.db !== "none" || o.redis ? "\n    depends_on:" : ""}${o.db !== "none" ? "\n      - db" : ""}${o.redis ? "\n      - redis" : ""}`,
  ];
  const volumes: string[] = [];
  if (o.db === "mysql") {
    services.push(`  db:
    image: mysql:8.4
    environment:
      MYSQL_DATABASE: app
      MYSQL_USER: app
      MYSQL_PASSWORD: app
      MYSQL_ROOT_PASSWORD: root
    ports:
      - "3306:3306"
    volumes:
      - db:/var/lib/mysql`);
    volumes.push("  db:");
  } else if (o.db === "postgres") {
    services.push(`  db:
    image: postgres:17-alpine
    environment:
      POSTGRES_DB: app
      POSTGRES_USER: app
      POSTGRES_PASSWORD: app
    ports:
      - "5432:5432"
    volumes:
      - db:/var/lib/postgresql/data`);
    volumes.push("  db:");
  }
  if (o.redis)
    services.push(`  redis:
    image: redis:7-alpine
    ports:
      - "6379:6379"`);
  const compose = `# Generated by Orbit (PHP + NGINX): local development only, passwords are placeholders.
services:
${services.join("\n\n")}
${volumes.length ? `\nvolumes:\n${volumes.join("\n")}\n` : ""}`;
  return [
    { path: "docker-compose.yml", text: compose },
    { path: "docker/php/Dockerfile", text: dockerfile },
    { path: "docker/nginx/default.conf", text: nginx },
  ];
}
