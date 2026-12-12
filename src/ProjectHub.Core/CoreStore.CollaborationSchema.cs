namespace ProjectHub.Core;

public sealed partial class CoreStore
{
    private const string CollaborationSchemaSql = """
        CREATE TABLE projecthub.knowledge_versions (
            commit_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            item_id uuid NOT NULL,
            version bigint NOT NULL CHECK (version > 0),
            project_id uuid NOT NULL REFERENCES projecthub.projects(id),
            device_id uuid,
            title varchar(160) NOT NULL,
            body text NOT NULL,
            evidence text NOT NULL,
            related_task_id uuid,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (project_id,item_id,version)
        );
        CREATE VIEW projecthub.knowledge_records AS
            SELECT k.*,
                jsonb_build_object('commitId',k.commit_id,'itemId',k.item_id,'version',k.version,
                    'title',k.title,'body',k.body,'evidence',k.evidence,'createdAt',k.created_at,
                    'deviceId',k.device_id,'relatedTaskId',k.related_task_id) AS record
            FROM projecthub.knowledge_versions k;
        """;

    private const string KnowledgeAssetSchemaSql = """
        CREATE TABLE projecthub.knowledge_asset_refs (
            project_id uuid NOT NULL,
            item_id uuid NOT NULL,
            knowledge_version bigint NOT NULL,
            position integer NOT NULL CHECK (position BETWEEN 1 AND 32),
            role text NOT NULL CHECK (role IN ('deliverable','used','evidence')),
            asset_id uuid NOT NULL,
            asset_version integer NOT NULL,
            locator varchar(512),
            PRIMARY KEY (project_id,item_id,knowledge_version,position),
            FOREIGN KEY (project_id,item_id,knowledge_version)
                REFERENCES projecthub.knowledge_versions(project_id,item_id,version),
            FOREIGN KEY (project_id,asset_id,asset_version)
                REFERENCES projecthub.asset_versions(project_id,asset_id,version)
        );
        CREATE UNIQUE INDEX knowledge_one_deliverable
            ON projecthub.knowledge_asset_refs(project_id,item_id,knowledge_version) WHERE role='deliverable';
        CREATE INDEX knowledge_by_deliverable
            ON projecthub.knowledge_asset_refs(project_id,asset_id,asset_version) WHERE role='deliverable';
        CREATE OR REPLACE VIEW projecthub.knowledge_records AS
            SELECT k.*,
                jsonb_build_object('commitId',k.commit_id,'itemId',k.item_id,'version',k.version,
                    'title',k.title,'body',k.body,'evidence',k.evidence,'createdAt',k.created_at,
                    'deviceId',k.device_id,'relatedTaskId',k.related_task_id,'assetRefs',coalesce((
                        SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('role',r.role,'assetId',r.asset_id,
                            'version',r.asset_version,'locator',r.locator)) ORDER BY r.position)
                        FROM projecthub.knowledge_asset_refs r
                        WHERE r.project_id=k.project_id AND r.item_id=k.item_id AND r.knowledge_version=k.version
                    ),'[]'::jsonb)) AS record
            FROM projecthub.knowledge_versions k;
        """;

    // Keep the original contents-view column order. The validity view depends on it and
    // knowledge_versions has gained additional fields since the earlier SELECT k.*.
    private const string ConnectorKnowledgeSchema = """
        ALTER TABLE projecthub.asset_versions
            ALTER COLUMN device_id DROP NOT NULL,
            ADD COLUMN connector_id uuid,
            ADD FOREIGN KEY (project_id,connector_id) REFERENCES projecthub.connectors(project_id,id),
            ADD CHECK (num_nonnulls(device_id,connector_id)=1);
        ALTER TABLE projecthub.knowledge_versions
            ALTER COLUMN device_id DROP NOT NULL,
            ADD COLUMN connector_id uuid,
            ADD FOREIGN KEY (project_id,connector_id) REFERENCES projecthub.connectors(project_id,id),
            ADD CHECK (num_nonnulls(device_id,connector_id)=1);
        """;

    private const string HandoffSchema = """
        ALTER TABLE projecthub.knowledge_versions ADD COLUMN handoff jsonb;
        CREATE OR REPLACE VIEW projecthub.knowledge_record_contents AS
            SELECT k.commit_id,k.item_id,k.version,k.project_id,k.device_id,k.title,
                k.body,k.evidence,k.related_task_id,k.created_at,
                jsonb_build_object('commitId',k.commit_id,'itemId',k.item_id,'version',k.version,
                    'title',k.title,'body',k.body,'evidence',k.evidence,'createdAt',k.created_at,
                    'relatedTaskId',k.related_task_id,'assetRefs',coalesce((
                        SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('role',r.role,'assetId',r.asset_id,
                            'version',r.asset_version,'locator',r.locator)) ORDER BY r.position)
                        FROM projecthub.knowledge_asset_refs r
                        WHERE r.project_id=k.project_id AND r.item_id=k.item_id AND r.knowledge_version=k.version
                    ),'[]'::jsonb))
                || jsonb_strip_nulls(jsonb_build_object('deviceId',k.device_id,'connectorId',k.connector_id,
                    'handoff',k.handoff,'aliases',CASE WHEN cardinality(k.search_aliases)>0 THEN k.search_aliases END)) AS record
            FROM projecthub.knowledge_versions k;
        """;

    private const string KnowledgeValiditySchemaSql = """
        ALTER TABLE projecthub.knowledge_versions
            ADD COLUMN validity jsonb,
            ADD COLUMN supersedes_item_id uuid,
            ADD COLUMN supersedes_version bigint,
            ADD CHECK ((supersedes_item_id IS NULL) = (supersedes_version IS NULL) AND item_id <> supersedes_item_id),
            ADD FOREIGN KEY (project_id,supersedes_item_id,supersedes_version)
                REFERENCES projecthub.knowledge_versions(project_id,item_id,version);
        CREATE UNIQUE INDEX knowledge_successor ON projecthub.knowledge_versions(project_id,supersedes_item_id)
            WHERE supersedes_item_id IS NOT NULL;
        CREATE UNIQUE INDEX knowledge_predecessor ON projecthub.knowledge_versions(project_id,item_id)
            WHERE supersedes_item_id IS NOT NULL;

        ALTER VIEW projecthub.knowledge_records RENAME TO knowledge_record_contents;
        CREATE VIEW projecthub.knowledge_records AS
        SELECT contents.commit_id,contents.item_id,contents.version,contents.project_id,contents.device_id,contents.title,
            contents.body,contents.evidence,contents.related_task_id,contents.created_at,
            contents.record || jsonb_build_object('validity',
                coalesce(k.validity,'{"kind":"legacy"}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
                    'status',CASE
                        WHEN k.validity IS NULL THEN 'unclassified'
                        WHEN k.validity->>'kind'='fact' THEN 'historical'
                        WHEN k.validity->>'kind'='observation' THEN CASE WHEN k.version=head.version THEN 'lastObserved' ELSE 'historical' END
                        WHEN successor.item_id IS NOT NULL OR k.version<head.version THEN 'superseded'
                        ELSE 'current' END,
                    'supersedesItemId',origin.supersedes_item_id,'supersedesVersion',origin.supersedes_version,
                    'supersededByItemId',coalesce(successor.item_id,CASE WHEN k.validity->>'kind'='decision' AND k.version<head.version THEN k.item_id END),
                    'currentDecision',terminal.decision
                ))) AS record
        FROM projecthub.knowledge_record_contents contents
        JOIN projecthub.knowledge_versions k ON k.commit_id=contents.commit_id
        CROSS JOIN LATERAL (SELECT v.version FROM projecthub.knowledge_versions v WHERE v.project_id=k.project_id
            AND v.item_id=k.item_id ORDER BY v.version DESC LIMIT 1) head
        LEFT JOIN projecthub.knowledge_versions origin ON origin.project_id=k.project_id AND origin.item_id=k.item_id
            AND origin.version<=k.version AND origin.supersedes_item_id IS NOT NULL
        LEFT JOIN projecthub.knowledge_versions successor ON successor.project_id=k.project_id AND successor.supersedes_item_id=k.item_id
        LEFT JOIN LATERAL (
            WITH RECURSIVE chain(item_id) AS (
                SELECT coalesce(successor.item_id,k.item_id)
                WHERE k.validity->>'kind'='decision' AND (successor.item_id IS NOT NULL OR k.version<head.version)
                UNION ALL
                SELECT n.item_id FROM chain c JOIN projecthub.knowledge_versions n
                    ON n.project_id=k.project_id AND n.supersedes_item_id=c.item_id
            )
            SELECT jsonb_build_object('itemId',v.item_id,'version',v.version,'title',v.title,'scope',v.validity->>'scope') AS decision
            FROM chain c JOIN projecthub.knowledge_versions v ON v.project_id=k.project_id AND v.item_id=c.item_id
            WHERE NOT EXISTS (SELECT 1 FROM projecthub.knowledge_versions n WHERE n.project_id=k.project_id AND n.supersedes_item_id=c.item_id)
            ORDER BY v.version DESC LIMIT 1
        ) terminal ON true;
        """;
}
