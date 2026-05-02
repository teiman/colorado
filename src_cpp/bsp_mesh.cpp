#include "bsp_mesh.h"
#include "quake_palette.h"
#include <cmath>
#include <unordered_map>

struct Vec3f { float x, y, z; };

static std::vector<Vec3f> get_face_vertices(const BSPData& bsp, const BSPFace& face) {
    std::vector<Vec3f> verts;
    for (int e = 0; e < face.numEdges; e++) {
        int surfedge = bsp.surfedges[face.firstEdge + e];
        int vertIdx;
        if (surfedge >= 0) vertIdx = bsp.edges[surfedge * 2];
        else               vertIdx = bsp.edges[(-surfedge) * 2 + 1];
        verts.push_back({
            bsp.vertices[vertIdx * 3],
            bsp.vertices[vertIdx * 3 + 1],
            bsp.vertices[vertIdx * 3 + 2]
        });
    }
    return verts;
}

static BSPMesh build_mesh_for_model(const BSPData& bsp, int firstFace, int numFaces) {
    std::unordered_map<int, std::vector<int>> facesByTex;
    std::vector<int> allFaceIndices;

    for (int fi = firstFace; fi < firstFace + numFaces; fi++) {
        const BSPFace& face = bsp.faces[fi];
        if (face.numEdges < 3) continue;
        const BSPTexInfo& ti = bsp.texinfo[face.texinfo];
        if (ti.flags & 1) continue; // TEX_SPECIAL
        if (ti.miptex < 0 || ti.miptex >= (int)bsp.textures.size()) continue;
        if (bsp.textures[ti.miptex].name.empty()) continue;

        facesByTex[ti.miptex].push_back(fi);
        allFaceIndices.push_back(fi);
    }

    LightmapAtlas lightmapAtlas = build_lightmap_atlas(bsp, allFaceIndices);
    int atlasSize = lightmapAtlas.atlasSize;

    BSPMesh mesh;
    mesh.totalTriangles = 0;

    for (auto& [texIndex, faceIndices] : facesByTex) {
        const BSPTexture& tex = bsp.textures[texIndex];
        float texW = tex.width > 0 ? (float)tex.width : 64.0f;
        float texH = tex.height > 0 ? (float)tex.height : 64.0f;

        std::vector<float> positions;
        std::vector<float> uvs;
        std::vector<uint32_t> indices;
        int vertCount = 0;

        for (int fi : faceIndices) {
            const BSPFace& face = bsp.faces[fi];
            const BSPTexInfo& ti = bsp.texinfo[face.texinfo];
            auto verts = get_face_vertices(bsp, face);
            int baseVert = vertCount;

            auto it = lightmapAtlas.faceAtlasInfo.find(fi);
            const FaceAtlasInfo* atlasInfo = (it != lightmapAtlas.faceAtlasInfo.end()) ? &it->second : nullptr;

            // Compute raw S/T for lightmap mapping
            std::vector<float> rawS, rawT;
            for (auto& v : verts) {
                float s = ti.vecs[0][0]*v.x + ti.vecs[0][1]*v.y + ti.vecs[0][2]*v.z + ti.vecs[0][3];
                float t = ti.vecs[1][0]*v.x + ti.vecs[1][1]*v.y + ti.vecs[1][2]*v.z + ti.vecs[1][3];
                rawS.push_back(s);
                rawT.push_back(t);
            }

            for (int vi = 0; vi < (int)verts.size(); vi++) {
                auto& v = verts[vi];
                float s = (ti.vecs[0][0]*v.x + ti.vecs[0][1]*v.y + ti.vecs[0][2]*v.z + ti.vecs[0][3]) / texW;
                float t = (ti.vecs[1][0]*v.x + ti.vecs[1][1]*v.y + ti.vecs[1][2]*v.z + ti.vecs[1][3]) / texH;

                float lmU = 0.5f / atlasSize;
                float lmV = 0.5f / atlasSize;

                if (atlasInfo) {
                    float localU = (rawS[vi] / 16.0f - atlasInfo->bmins) / (float)atlasInfo->w;
                    float localV = (rawT[vi] / 16.0f - atlasInfo->bmint) / (float)atlasInfo->h;
                    lmU = (atlasInfo->x + localU * atlasInfo->w + 0.5f) / atlasSize;
                    lmV = (atlasInfo->y + localV * atlasInfo->h + 0.5f) / atlasSize;
                }

                positions.push_back(v.x); positions.push_back(v.y); positions.push_back(v.z);
                uvs.push_back(s); uvs.push_back(t); uvs.push_back(lmU); uvs.push_back(lmV);
                vertCount++;
            }

            // Fan triangulation
            for (int i = 1; i < (int)verts.size() - 1; i++) {
                indices.push_back(baseVert);
                indices.push_back(baseVert + i);
                indices.push_back(baseVert + i + 1);
            }
        }

        // Build interleaved vertex buffer
        MeshGroup group;
        group.texIndex = texIndex;
        group.vertexCount = vertCount;
        group.vertexData.resize(vertCount * 7);
        for (int i = 0; i < vertCount; i++) {
            group.vertexData[i*7]   = positions[i*3];
            group.vertexData[i*7+1] = positions[i*3+1];
            group.vertexData[i*7+2] = positions[i*3+2];
            group.vertexData[i*7+3] = uvs[i*4];
            group.vertexData[i*7+4] = uvs[i*4+1];
            group.vertexData[i*7+5] = uvs[i*4+2];
            group.vertexData[i*7+6] = uvs[i*4+3];
        }
        group.indexData = std::move(indices);
        group.indexCount = (int)group.indexData.size();
        mesh.totalTriangles += group.indexCount / 3;
        mesh.groups.push_back(std::move(group));
    }

    mesh.lightmapAtlas = std::move(lightmapAtlas);
    return mesh;
}

BSPMesh build_bsp_mesh(const BSPData& bsp) {
    if (bsp.models.empty()) return {};
    return build_mesh_for_model(bsp, bsp.models[0].firstFace, bsp.models[0].numFaces);
}

BSPMesh build_submodel_mesh(const BSPData& bsp, int modelIndex) {
    if (modelIndex < 0 || modelIndex >= (int)bsp.models.size()) return {};
    return build_mesh_for_model(bsp, bsp.models[modelIndex].firstFace, bsp.models[modelIndex].numFaces);
}

std::vector<uint8_t> texture_to_rgba(const BSPTexture& tex) {
    if (tex.pixels.empty()) return {};
    std::vector<uint8_t> rgba(tex.width * tex.height * 4);
    for (size_t i = 0; i < tex.pixels.size(); i++) {
        const uint8_t* c = QUAKE_PALETTE[tex.pixels[i]];
        rgba[i*4]   = c[0];
        rgba[i*4+1] = c[1];
        rgba[i*4+2] = c[2];
        rgba[i*4+3] = 255;
    }
    return rgba;
}
