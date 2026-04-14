# Colorado - Editor de mapas DEM (Quake 1)

## Descripcion

Aplicacion web para cargar, visualizar y editar ficheros `.dem` de Quake 1.
Renderiza el mundo y los modelos usando WebGL en modo de alto rendimiento (sin luces).

## Objetivo

Permitir realizar operaciones de edicion sobre los mapas DEM:

- Cargar ficheros `.dem`
- Visualizar el mundo y modelos en 3D
- Editar y eliminar partes del dem
- Añadir nuevas partes

## Stack tecnico

- **Renderizado:** WebGL
- **Librerias Quake:** `D:\code\modelcatalog` (lectura de `.mdl`, texturas, WAVs)


## Rutas locales

| Recurso | Ruta | Contenido |
|---------|------|-----------|
| Quake 1 | `D:\quake` | Instalacion del juego (`ID1/PAK0.PAK`, `PAK1.PAK`, demos, configs) |
| Librerias Quake | `D:\code\modelcatalog` | Parseo de `.mdl`, texturas y WAVs |
| Motor Quake (ref) | `D:\quake\carviary\src_cpp` | Engine C++ completo: carga BSP, rendering GL, parseo DEM |

## Tareas pendientes

- [ ] Estructura inicial del proyecto (HTML + JS + WebGL)
- [ ] Carga y parseo de ficheros `.dem`
- [ ] Renderizado basico del mundo
- [ ] Renderizado de modelos
- [ ] Herramientas de corte y edicion
- [ ] Exportacion del resultado editado
- [ ] Reproducir el resultado con carviary.exe en d:\quake
