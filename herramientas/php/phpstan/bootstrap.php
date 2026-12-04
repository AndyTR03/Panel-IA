<?php
// Arranque de PHPStan para un proyecto Laravel sin instalar nada en él: carga su autoload y registra los alias de
// las fachadas (DB, Auth, Config…) que Laravel crea al arrancar; sin ellos, `use DB;` sería una clase desconocida.
$dir = getenv('PANEL_PHPSTAN_PROYECTO');
if (!$dir || !is_file($dir . '/vendor/autoload.php')) {
    return;
}
require_once $dir . '/vendor/autoload.php';

$alias = [];
if (class_exists(Illuminate\Support\Facades\Facade::class) && method_exists(Illuminate\Support\Facades\Facade::class, 'defaultAliases')) {
    $alias = Illuminate\Support\Facades\Facade::defaultAliases()->toArray();
}
// Los alias propios del proyecto (config/app.php) sin evaluar el archivo entero: solo 'Nombre' => Clase::class.
$app = @file_get_contents($dir . '/config/app.php');
if ($app && preg_match_all("/'(\\w+)'\\s*=>\\s*\\\\?([\\w\\\\]+)::class/", $app, $m, PREG_SET_ORDER)) {
    foreach ($m as $x) {
        if (!isset($alias[$x[1]]) && strpos($x[2], 'Facade') !== false) {
            $alias[$x[1]] = $x[2];
        }
    }
}
foreach ($alias as $nombre => $clase) {
    if (!class_exists($nombre, false) && class_exists($clase)) {
        class_alias($clase, $nombre);
    }
}
